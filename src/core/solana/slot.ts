import { z } from "zod"
import { ToolError } from "../errors"
import { RpcRefusal, type JsonRpcClient } from "../rpc/client"
import type { Sleep } from "../write/wait"
import {
  accountFromValue,
  accountValueSchema,
  COMMITMENT,
  readAnswer,
  unreadable,
  wholeNumber,
  type AccountEncoding,
  type SolanaAccount,
} from "./reads"
import type { SlotSummary } from "./read.schemas.shared"
import { parseTokenAccount, type TokenAccountFacts } from "./reads.token"
import { sleepOf } from "./sleep"

/** The most addresses one `getMultipleAccounts` takes. */
const ACCOUNTS_PER_REQUEST = 100

/** The JSON-RPC code of "Minimum context slot has not been reached": the node is behind the slot a request asked for. */
const MIN_CONTEXT_SLOT_CODE = -32016

/** How long a node behind the read's slot is given to catch up before the one retry: about a slot. */
const BEHIND_SLOT_WAIT_MS = 400

/** A request is tried this many times when the node is behind the read's slot. */
const BEHIND_SLOT_ATTEMPTS = 2

/** How a read pauses before it retries, and the signal that cuts the pause short. */
export type SlotReadOptions = { readonly sleep?: Sleep; readonly signal?: AbortSignal }

/** A token account the owner holds, with the address of the account and the decimals of its mint. */
export type OwnedTokenAccount = TokenAccountFacts & { address: string; decimals: number }

/** How one request of a read is made: the method, the config fields beyond the commitment and the slot, and what its answer is called in a refusal. */
export type ContextRequest = { config?: Readonly<Record<string, unknown>>; noun: string }

/**
 * The slot of one read of Solana state: the slot of the first answer, which every later request of the read is made
 * not to precede (`minContextSlot`), and the latest slot any answer came from.
 */
export class SlotRead {
  readonly #sleep: Sleep
  readonly #signal: AbortSignal | undefined
  #first: bigint | undefined
  #latest: bigint | undefined

  constructor(options: SlotReadOptions = {}) {
    this.#sleep = sleepOf({ sleep: options.sleep })
    this.#signal = options.signal
  }

  /** Records the slot an answer came from. */
  record(slot: bigint): void {
    this.#first ??= slot
    if (this.#latest === undefined || slot > this.#latest) this.#latest = slot
  }

  /** The slot no later request of the read may be answered from before; `undefined` until the first answer. */
  minContextSlot(): bigint | undefined {
    return this.#first
  }

  /** The slot of the first answer and of the latest; `undefined` until the read has an answer. */
  get slots(): { from: bigint; to: bigint } | undefined {
    return this.#first === undefined || this.#latest === undefined ? undefined : { from: this.#first, to: this.#latest }
  }

  /** Pauses for a node that is behind the read's slot to catch up. */
  pause(): Promise<void> {
    return this.#sleep(BEHIND_SLOT_WAIT_MS, this.#signal)
  }
}

function isBehindSlot(error: unknown): boolean {
  return error instanceof RpcRefusal && error.rpc.code === MIN_CONTEXT_SLOT_CODE
}

function behindSlot(client: JsonRpcClient, slot: bigint): ToolError {
  return new ToolError(
    "upstream_error",
    `${client.name} has not reached slot ${slot}, the slot this read started at; try again in a moment.`,
    { details: { reason: "behind_slot", slot: slot.toString() } },
  )
}

/**
 * Calls `method`, which answers `{ context: { slot }, value }`, with `params` followed by a config of the `confirmed`
 * commitment, `request.config` and the read's `minContextSlot`, and returns `value` checked against `schema`. The
 * answer's slot is recorded in `read`. A node behind the read's slot is asked once more after a short wait, and then
 * fails the read as `upstream_error` with `details.reason` `behind_slot`.
 */
export async function withContext<T>(
  client: JsonRpcClient,
  method: string,
  params: readonly unknown[],
  schema: z.ZodType<T>,
  read: SlotRead,
  request: ContextRequest,
): Promise<T> {
  const answerSchema = z.object({ context: z.object({ slot: wholeNumber }), value: schema })
  const minContextSlot = read.minContextSlot()
  const config = {
    ...COMMITMENT,
    ...request.config,
    ...(minContextSlot === undefined ? {} : { minContextSlot: Number(minContextSlot) }),
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await readAnswer(client, method, [...params, config], answerSchema, request.noun)
      read.record(BigInt(answer.context.slot))
      return answer.value
    } catch (error) {
      if (minContextSlot === undefined || !isBehindSlot(error)) throw error
      if (attempt >= BEHIND_SLOT_ATTEMPTS) throw behindSlot(client, minContextSlot)
      await read.pause()
    }
  }
}

/**
 * The accounts at `addresses`, in order and `null` for one that does not exist, read at the read's slot: they go in
 * requests of 100 (`getMultipleAccounts`), one after another, so each carries the slot of the one before. Data comes
 * parsed (`jsonParsed`, where the node knows the owner's layout) or as bytes (`base64`).
 */
export async function readAccounts(
  client: JsonRpcClient,
  read: SlotRead,
  addresses: readonly string[],
  { encoding }: { encoding: AccountEncoding },
): Promise<(SolanaAccount | null)[]> {
  const method = "getMultipleAccounts"
  const accounts: (SolanaAccount | null)[] = []
  for (let from = 0; from < addresses.length; from += ACCOUNTS_PER_REQUEST) {
    const chunk = addresses.slice(from, from + ACCOUNTS_PER_REQUEST)
    const values = await withContext(
      client,
      method,
      [chunk],
      z.array(accountValueSchema.nullable()).length(chunk.length),
      read,
      { config: { encoding }, noun: "a list of accounts" },
    )
    accounts.push(...values.map((value) => (value === null ? null : accountFromValue(client, method, value, encoding))))
  }
  return accounts
}

/**
 * The token accounts `owner` holds under the token program `program`, read at the read's slot
 * (`getTokenAccountsByOwner`), in the order the node lists them.
 */
export async function tokenAccountsByOwner(
  client: JsonRpcClient,
  read: SlotRead,
  owner: string,
  program: string,
): Promise<OwnedTokenAccount[]> {
  const method = "getTokenAccountsByOwner"
  const listed = await withContext(
    client,
    method,
    [owner, { programId: program }],
    z.array(z.object({ pubkey: z.string(), account: accountValueSchema })),
    read,
    { config: { encoding: "jsonParsed" }, noun: "a list of token accounts" },
  )
  return listed.map(({ pubkey, account }) => {
    const { facts, decimals } = parseTokenAccount(
      client,
      method,
      pubkey,
      accountFromValue(client, method, account, "jsonParsed"),
    )
    if (decimals === undefined) throw unreadable(client, method, "a token account with its decimals")
    return { address: pubkey, ...facts, decimals }
  })
}

/** The lamports of `address` at the read's slot; 0 for an address with no account. */
export async function balanceAt(client: JsonRpcClient, read: SlotRead, address: string): Promise<bigint> {
  const lamports = await withContext(client, "getBalance", [address], wholeNumber, read, { noun: "a balance" })
  return BigInt(lamports)
}

/**
 * The slot a result names: `slot` is where the read started, and `slots` the span when a later request was answered
 * from a later slot. A read with no answer yet is `internal_error`: it has no state to name.
 */
export function slotSummary(read: SlotRead): SlotSummary {
  const slots = read.slots
  if (slots === undefined) throw new ToolError("internal_error", "A read named its slot before any answer came.")
  const { from, to } = slots
  return { slot: from.toString(), slots: to > from ? { from: from.toString(), to: to.toString() } : null }
}

import { base58, base64 } from "@scure/base"
import { z } from "zod"
import { solanaChain, type SolanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { solanaClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress, SOLANA_ADDRESS_BYTES } from "./address"
import { priorityFee } from "./fees"
import { systemTransfer } from "./instructions"
import { compileLegacyMessage } from "./message"
import { EXAMPLE_COMPUTE_UNITS, type FeesResult } from "./read.fees.schema"
import { failureReason, isFailedRead } from "./read.failure"
import { solText } from "./read.format"
import {
  COMMITMENT,
  latestBlockhash,
  readAnswer,
  recentPrioritizationFees,
  wholeNumber,
  type PrioritizationFee,
} from "./reads"

/** What `fees` takes: the cluster's key and the accounts a transaction would write, both optional until the method needs them. */
export type FeesArgs = { chain?: string; accounts?: string[] }

/** The most accounts `getRecentPrioritizationFees` takes. */
const MAX_FEE_ACCOUNTS = 128

/** The percentiles of the recent prices a result gives. */
const PERCENTILES = { p25: 25, p50: 50, p75: 75, p90: 90 } as const

/** A tenth of a percent, as a divisor: shares are given to one decimal. */
const TENTHS_PER_PERCENT = 10
const PERCENT = 100

/** The two accounts of the sample transfer the base fee is priced with; it is never signed or sent, so they hold nothing. */
const SAMPLE_PAYER = base58.encode(new Uint8Array(SOLANA_ADDRESS_BYTES).fill(1))
const SAMPLE_RECIPIENT = base58.encode(new Uint8Array(SOLANA_ADDRESS_BYTES).fill(2))

const EXAMPLE_ASSUMPTION = `The ${EXAMPLE_COMPUTE_UNITS} compute unit limit is an assumption: a plain SOL transfer uses about 150 units, so a transaction that sets a larger limit pays that much more.`

type BaseFee = { lamports: bigint } | { reason: string }

function whole(value: bigint): string {
  return value.toString()
}

function ascending(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** The nearest-rank percentile `percent` of `sorted`, which is in ascending order and not empty. */
function percentile(sorted: readonly bigint[], percent: number): bigint {
  return sorted[Math.max(Math.ceil((sorted.length * percent) / PERCENT) - 1, 0)]
}

/** The share of `entries` with a fee above 0, as a percentage to one decimal. */
function nonzeroShare(entries: readonly PrioritizationFee[]): number {
  const paid = entries.filter(({ fee }) => fee > 0n).length
  return Math.round((paid * PERCENT * TENTHS_PER_PERCENT) / entries.length) / TENTHS_PER_PERCENT
}

/** What a one-signature message costs, as the cluster prices it: the fee of a sample transfer, never signed or sent. */
async function baseFee(client: JsonRpcClient): Promise<BaseFee> {
  try {
    const { blockhash } = await latestBlockhash(client)
    const message = compileLegacyMessage({
      feePayer: SAMPLE_PAYER,
      recentBlockhash: blockhash,
      instructions: [systemTransfer(SAMPLE_PAYER, SAMPLE_RECIPIENT, 1n)],
    })
    const { value } = await readAnswer(
      client,
      "getFeeForMessage",
      [base64.encode(message), COMMITMENT],
      z.object({ value: wholeNumber.nullable() }),
      "a fee",
    )
    if (value === null)
      return { reason: "the cluster priced the sample message at no fee: its blockhash was not known" }
    return { lamports: BigInt(value) }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return { reason: failureReason(error) }
  }
}

function costAt(chain: SolanaChain, price: bigint, base: bigint | undefined) {
  const priority = priorityFee(price, EXAMPLE_COMPUTE_UNITS)
  return {
    priority_fee_lamports: whole(priority),
    total_lamports: base === undefined ? null : whole(base + priority),
    total: base === undefined ? null : solText(chain, base + priority),
  }
}

/** The result's figures of the recent prices (all `null` for none), and the example transfer at two of them. */
function priorityPart(
  chain: SolanaChain,
  entries: readonly PrioritizationFee[],
  base: bigint | undefined,
): Pick<FeesResult, "priority_fee_micro_lamports" | "nonzero_share" | "slots" | "example"> {
  if (entries.length === 0)
    return { priority_fee_micro_lamports: null, nonzero_share: null, slots: null, example: null }
  const prices = entries.map(({ fee }) => fee).sort(ascending)
  const slots = entries.map(({ slot }) => slot).sort(ascending)
  return {
    priority_fee_micro_lamports: {
      p25: whole(percentile(prices, PERCENTILES.p25)),
      p50: whole(percentile(prices, PERCENTILES.p50)),
      p75: whole(percentile(prices, PERCENTILES.p75)),
      p90: whole(percentile(prices, PERCENTILES.p90)),
      max: whole(prices[prices.length - 1]),
    },
    nonzero_share: nonzeroShare(entries),
    slots: { from: whole(slots[0]), to: whole(slots[slots.length - 1]) },
    example: {
      compute_units: EXAMPLE_COMPUTE_UNITS,
      assumption: EXAMPLE_ASSUMPTION,
      p50: costAt(chain, percentile(prices, PERCENTILES.p50), base),
      p75: costAt(chain, percentile(prices, PERCENTILES.p75), base),
    },
  }
}

function accountsOf(accounts: readonly string[] | undefined): string[] {
  if ((accounts?.length ?? 0) > MAX_FEE_ACCOUNTS) {
    throw new ToolError("invalid_argument", `Method "fees" takes at most ${MAX_FEE_ACCOUNTS} \`accounts\`.`)
  }
  return (accounts ?? []).map((address, index) => parseSolanaAddress(address, `accounts[${index}]`))
}

/**
 * What it costs to land a transaction on `chain` now: the prices recent slots took per compute unit
 * (`getRecentPrioritizationFees`, over the node's last ~150 slots, scoped to `accounts` when given; percentiles over
 * every slot, zeros included), the base fee the cluster charges for a one-signature message (`getFeeForMessage` of a
 * sample transfer, which is never signed or sent) and an example transfer at the median and the 75th percentile. A
 * base fee that could not be read is `null` and in `not_read`, never replaced by a constant.
 */
export async function readFees(args: FeesArgs, ctx: ToolContext, deps: RpcDeps): Promise<FeesResult> {
  if (args.chain === undefined) throw new ToolError("invalid_argument", 'Method "fees" needs `chain`.')
  const chain = solanaChain(args.chain)
  const accounts = accountsOf(args.accounts)
  const client = solanaClient(chain, { ...deps, signal: ctx.signal })
  const [entries, base] = await Promise.all([recentPrioritizationFees(client, accounts), baseFee(client)])
  const baseLamports = "lamports" in base ? base.lamports : undefined
  const notRead = [
    ...("reason" in base ? [`The base fee was not read: ${base.reason}`] : []),
    ...(entries.length === 0 ? ["The node listed no recent prioritization fees."] : []),
  ]
  return {
    chain: chain.key,
    accounts,
    ...priorityPart(chain, entries, baseLamports),
    base_fee_per_signature:
      baseLamports === undefined ? null : { lamports: whole(baseLamports), sol: solText(chain, baseLamports) },
    not_read: notRead,
  }
}

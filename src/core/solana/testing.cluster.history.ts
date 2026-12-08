import { base58 } from "@scure/base"
import { formatAmount } from "../amount"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { isPlainObject } from "../rpc/mask"
import type { FakeRpcAnswer } from "../rpc/testing"
import { encodeBase58 } from "./base58.fixtures"
import type { MessageHeader, MessageInstruction } from "./message.decode"
import { SIGNATURE_BYTES } from "./message"
import { invalidParams, NODE_ERROR_CODES } from "./testing.cluster.answers"

/** The unix time of slot 0 in the fake; each slot is a second later. */
const FIRST_BLOCK_TIME = 1_700_000_000

/** The unix time of the block of `slot` in the fake. */
export function blockTimeAt(slot: bigint): number {
  return FIRST_BLOCK_TIME + Number(slot)
}

/** The message of a transaction the fake holds: as `decodeMessage` returns one, with the accounts it lists itself. */
export type FakeLandedMessage = {
  /** `"0"` for a v0 message, whose loaded accounts are in the meta's `loadedAddresses`; `"1"` for a version 1 one; legacy by default. */
  version?: "legacy" | "0" | "1"
  /** A version 1 message's own configuration, each field unset by default; ignored for the other versions. */
  config?: { priorityFee?: bigint; computeUnitLimit?: number; loadedAccountsDataSizeLimit?: number; heapSize?: number }
  header: MessageHeader
  staticKeys: readonly string[]
  recentBlockhash: string
  instructions: readonly MessageInstruction[]
}

/** One token balance of a transaction, before or after it. */
export type FakeTokenBalance = { accountIndex: number; mint: string; owner?: string; amount: bigint; decimals: number }

/** What a transaction records of its run. */
export type FakeTransactionMeta = {
  fee: bigint
  /** The transaction's error as the cluster shows it; none by default. */
  err?: unknown
  preBalances: readonly bigint[]
  postBalances: readonly bigint[]
  preTokenBalances?: readonly FakeTokenBalance[]
  postTokenBalances?: readonly FakeTokenBalance[]
  innerInstructions?: readonly { index: number; instructions: readonly MessageInstruction[] }[]
  logMessages?: readonly string[]
  computeUnitsConsumed?: number
  /** The accounts a v0 message loaded from its lookup tables, in the order its instructions index them after its own. */
  loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] }
}

/** A transaction that has landed: where, when, what it said and what it recorded. */
export type FakeTransactionInit = {
  signature: string
  slot: bigint
  /** Defaults to the time of its slot. */
  blockTime?: number
  message: FakeLandedMessage
  meta: FakeTransactionMeta
}

/** A reward of a block: a leader's fees, rent or a stake's. */
export type FakeReward = { pubkey: string; lamports: bigint; rewardType: "Fee" | "Rent" | "Staking" | "Voting" }

/** What the fake's slots and hashes are, for answering about a block. */
export type FakeClock = { slot: bigint; slotOffset: bigint; blockhashAt: (height: bigint) => string }

function instructionJson({ programIndex, accountIndexes, data }: MessageInstruction) {
  return { programIdIndex: programIndex, accounts: accountIndexes, data: encodeBase58(data), stackHeight: null }
}

function tokenBalanceJson({ accountIndex, mint, owner, amount, decimals }: FakeTokenBalance) {
  return {
    accountIndex,
    mint,
    ...(owner === undefined ? {} : { owner }),
    programId: SOLANA_PROGRAMS.tokenProgram,
    uiTokenAmount: {
      amount: amount.toString(),
      decimals,
      uiAmount: Number(amount) / 10 ** decimals,
      uiAmountString: formatAmount(amount, decimals),
    },
  }
}

/** The signatures of a transaction: its own and, for each other signer, a stand-in. */
function signaturesOf({ signature, message }: FakeTransactionInit): string[] {
  return Array.from({ length: message.header.requiredSignatures }, (_, index) =>
    index === 0 ? signature : base58.encode(new Uint8Array(SIGNATURE_BYTES).fill(index)),
  )
}

/** The transaction and its meta as `getTransaction` and `getBlock` answer them in `json`. */
export function recordJson(init: FakeTransactionInit): Record<string, unknown> {
  const { message, meta } = init
  const { header } = message
  const isV0 = message.version === "0"
  const isV1 = message.version === "1"
  const { config } = message
  return {
    transaction: {
      signatures: signaturesOf(init),
      message: {
        header: {
          numRequiredSignatures: header.requiredSignatures,
          numReadonlySignedAccounts: header.readonlySigned,
          numReadonlyUnsignedAccounts: header.readonlyUnsigned,
        },
        accountKeys: [...message.staticKeys],
        recentBlockhash: message.recentBlockhash,
        instructions: message.instructions.map(instructionJson),
        ...(isV0 ? { addressTableLookups: [] } : {}),
        ...(isV1
          ? {
              transactionConfig: {
                priorityFee: config?.priorityFee === undefined ? null : Number(config.priorityFee),
                computeUnitLimit: config?.computeUnitLimit ?? null,
                loadedAccountsDataSizeLimit: config?.loadedAccountsDataSizeLimit ?? null,
                heapSize: config?.heapSize ?? null,
              },
            }
          : {}),
      },
    },
    meta: {
      err: meta.err ?? null,
      status: meta.err === undefined || meta.err === null ? { Ok: null } : { Err: meta.err },
      fee: Number(meta.fee),
      preBalances: meta.preBalances.map(Number),
      postBalances: meta.postBalances.map(Number),
      preTokenBalances: (meta.preTokenBalances ?? []).map(tokenBalanceJson),
      postTokenBalances: (meta.postTokenBalances ?? []).map(tokenBalanceJson),
      innerInstructions: (meta.innerInstructions ?? []).map(({ index, instructions }) => ({
        index,
        instructions: instructions.map(instructionJson),
      })),
      logMessages: [...(meta.logMessages ?? [])],
      rewards: [],
      loadedAddresses: {
        writable: [...(meta.loadedAddresses?.writable ?? [])],
        readonly: [...(meta.loadedAddresses?.readonly ?? [])],
      },
      ...(meta.computeUnitsConsumed === undefined ? {} : { computeUnitsConsumed: meta.computeUnitsConsumed }),
    },
    version: isV1 ? 1 : isV0 ? 0 : "legacy",
  }
}

/** The version a message says of itself, as a number; legacy is below 0. */
function versionNumber({ version }: FakeLandedMessage): number {
  return version === undefined || version === "legacy" ? -1 : Number(version)
}

/**
 * The refusal a node answers when a request would return a transaction of a version above the
 * `maxSupportedTransactionVersion` of its `config` (none, or not a number, lets only legacy ones pass): it names the
 * version of the first such record. `undefined` when every record passes.
 */
export function unsupportedVersionRefusal(
  transactions: readonly FakeTransactionInit[],
  config: unknown,
): FakeRpcAnswer | undefined {
  const given = isPlainObject(config) ? config.maxSupportedTransactionVersion : undefined
  const max = typeof given === "number" ? given : -1
  const refused = transactions.find(({ message }) => versionNumber(message) > max)
  if (refused === undefined) return undefined
  const version = versionNumber(refused.message)
  return nodeError(
    NODE_ERROR_CODES.unsupportedVersion,
    `Transaction version (${version}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${version}`,
  )
}

function nodeError(code: number, message: string): FakeRpcAnswer {
  return { error: { code, message } }
}

/**
 * The transactions that have landed and what the cluster holds of its blocks, for `getTransaction` and `getBlock`:
 * each transaction by signature, the slots that were skipped, the slots before which the ledger is cleaned up, and
 * the rewards of a slot.
 */
export class FakeHistory {
  readonly #transactions = new Map<string, FakeTransactionInit>()
  readonly #skipped = new Set<bigint>()
  readonly #rewards = new Map<bigint, FakeReward[]>()
  #firstSlot = 0n

  /** Records a landed transaction, in the order it landed within its slot. */
  add(init: FakeTransactionInit): void {
    this.#transactions.set(init.signature, init)
  }

  /** Every transaction recorded, in the order it was added. */
  all(): FakeTransactionInit[] {
    return [...this.#transactions.values()]
  }

  /** Makes `slot` a slot with no block. */
  skip(slot: bigint): void {
    this.#skipped.add(slot)
  }

  /** Cleans up the ledger before `slot`: a block of an earlier slot is no longer held. */
  pruneBefore(slot: bigint): void {
    this.#firstSlot = slot
  }

  /** Sets the rewards the block of `slot` lists. */
  setRewards(slot: bigint, rewards: readonly FakeReward[]): void {
    this.#rewards.set(slot, [...rewards])
  }

  /** What `getTransaction` answers for `[signature, config]`: the transaction, or `null` for one never landed. */
  transaction([signature, config]: unknown[]): FakeRpcAnswer {
    const init = this.#transactions.get(String(signature))
    if (init === undefined) return { result: null }
    const refusal = unsupportedVersionRefusal([init], config)
    if (refusal !== undefined) return refusal
    return {
      result: { slot: Number(init.slot), blockTime: init.blockTime ?? blockTimeAt(init.slot), ...recordJson(init) },
    }
  }

  /** What `getBlock` answers for `[slot, config]`: the block in full, or the refusal for a slot with no block. */
  block([slot, config]: unknown[], clock: FakeClock): FakeRpcAnswer {
    if (!isPlainObject(config) || config.encoding !== "json" || config.transactionDetails !== "full") {
      return invalidParams("The fake serves the blocks of getBlock in full, as json, only.")
    }
    const at = BigInt(Number(slot))
    if (at > clock.slot) return nodeError(NODE_ERROR_CODES.blockNotAvailable, `Block not available for slot ${at}`)
    if (at < this.#firstSlot) {
      const message = `Block cleaned up, does not exist on node. First available block: ${this.#firstSlot}`
      return nodeError(NODE_ERROR_CODES.blockCleanedUp, message)
    }
    if (this.#skipped.has(at)) {
      return nodeError(
        NODE_ERROR_CODES.slotSkipped,
        `Slot ${at} was skipped, or missing due to ledger jump to recent snapshot`,
      )
    }
    const height = at - clock.slotOffset
    const landed = [...this.#transactions.values()].filter((init) => init.slot === at)
    const refusal = unsupportedVersionRefusal(landed, config)
    if (refusal !== undefined) return refusal
    const transactions = landed.map(recordJson)
    const rewards = (this.#rewards.get(at) ?? []).map((reward) => ({
      pubkey: reward.pubkey,
      lamports: Number(reward.lamports),
      postBalance: 0,
      rewardType: reward.rewardType,
      commission: null,
    }))
    return {
      result: {
        blockhash: clock.blockhashAt(height),
        previousBlockhash: clock.blockhashAt(height - 1n),
        parentSlot: Number(at - 1n),
        blockHeight: Number(height),
        blockTime: blockTimeAt(at),
        transactions,
        ...(config.rewards === false ? {} : { rewards }),
      },
    }
  }
}

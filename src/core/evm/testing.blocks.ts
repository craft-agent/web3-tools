import { quantityHex } from "./abi"
import { blockHashOf, transactionObject, ZERO_ADDRESS, type FakeReceipt } from "./testing.shapes"

/** What a test may set of a block of the fake chain besides its transactions; every part is optional. */
export type FakeBlockFields = {
  /** The block's fee recipient. */
  miner?: string
  /** The base fee per gas; `null` for a block that has none. Absent, the chain's own. */
  baseFee?: bigint | null
  gasLimit?: bigint
  /** Absent, the gas the block's transactions used. */
  gasUsed?: bigint
  /** How many withdrawals the block holds; absent, it has no `withdrawals` field. */
  withdrawals?: number
  blobGasUsed?: bigint
  excessBlobGas?: bigint
}

/** What `eth_feeHistory` answers: the base fees (one more than the rows of rewards, the last being the next block's) and each block's rewards. */
export type FakeFeeHistory = { baseFees: bigint[]; rewards: bigint[][]; gasUsedRatio?: number[] }

/** What a block is made of besides its own state. */
export type FakeBlockEnv = { chainId: number; baseFee: bigint | undefined }

const SECONDS_PER_BLOCK = 12n
const BLOCK_GAS_LIMIT = 30_000_000n
const DEFAULT_GAS_USED_RATIO = 0.5
/** A default reward at the percentile `p` is the tip scaled by `p` over this. */
const MEDIAN_PERCENTILE = 50n

/** The blocks of a fake chain: which transactions each holds, their receipts, and the fields a test set. */
export class FakeBlockStore {
  readonly #hashes = new Map<bigint, string[]>()
  readonly #receipts = new Map<string, FakeReceipt>()
  readonly #fields = new Map<bigint, FakeBlockFields>()

  /** Puts a mined transaction's receipt at the end of its block. */
  put(receipt: FakeReceipt): void {
    this.#receipts.set(receipt.tx.hash, receipt)
    this.#hashes.set(receipt.blockNumber, [...(this.#hashes.get(receipt.blockNumber) ?? []), receipt.tx.hash])
  }

  /** The receipt of a mined transaction. */
  receiptOf(hash: string): FakeReceipt | undefined {
    return this.#receipts.get(hash.toLowerCase())
  }

  /** Every mined transaction's receipt, by block and then by its place in the block. */
  receipts(): FakeReceipt[] {
    return [...this.#receipts.values()].sort((a, b) =>
      a.blockNumber === b.blockNumber ? a.index - b.index : a.blockNumber < b.blockNumber ? -1 : 1,
    )
  }

  /** How many transactions block `number` holds. */
  countIn(number: bigint): number {
    return this.#hashes.get(number)?.length ?? 0
  }

  /** Sets the fields of block `number`, over any set before. */
  setFields(number: bigint, fields: FakeBlockFields): void {
    this.#fields.set(number, { ...this.#fields.get(number), ...fields })
  }

  /** The number of the block whose hash is `hash`, among those up to `head`. */
  numberOf(hash: unknown, head: bigint): bigint | undefined {
    for (let number = head; number >= 0n; number--) {
      if (blockHashOf(number) === String(hash).toLowerCase()) return number
    }
    return undefined
  }

  /** Block `number` as `eth_getBlockByNumber` answers it; with `full`, its transactions as objects. */
  blockObject(number: bigint, full: boolean, env: FakeBlockEnv): Record<string, unknown> {
    const hashes = this.#hashes.get(number) ?? []
    const receipts = hashes.map((hash) => this.#receipts.get(hash) as FakeReceipt)
    const fields = this.#fields.get(number) ?? {}
    const baseFee = fields.baseFee === undefined ? env.baseFee : (fields.baseFee ?? undefined)
    const used = receipts.reduce((sum, receipt) => sum + receipt.gasUsed, 0n)
    return {
      number: quantityHex(number),
      hash: blockHashOf(number),
      parentHash: blockHashOf(number - 1n),
      timestamp: quantityHex(number * SECONDS_PER_BLOCK),
      miner: fields.miner ?? ZERO_ADDRESS,
      gasLimit: quantityHex(fields.gasLimit ?? BLOCK_GAS_LIMIT),
      gasUsed: quantityHex(fields.gasUsed ?? used),
      transactions: full ? receipts.map((receipt) => transactionObject(receipt.tx, env.chainId, receipt)) : hashes,
      ...(baseFee === undefined ? {} : { baseFeePerGas: quantityHex(baseFee) }),
      ...(fields.withdrawals === undefined
        ? {}
        : {
            withdrawals: Array.from({ length: fields.withdrawals }, (_, index) => ({
              index: quantityHex(BigInt(index)),
              validatorIndex: "0x0",
              address: ZERO_ADDRESS,
              amount: "0x1",
            })),
          }),
      ...(fields.blobGasUsed === undefined ? {} : { blobGasUsed: quantityHex(fields.blobGasUsed) }),
      ...(fields.excessBlobGas === undefined ? {} : { excessBlobGas: quantityHex(fields.excessBlobGas) }),
    }
  }
}

/**
 * The answer of `eth_feeHistory(count, "latest", percentiles)`: `history` when a test set one, else `count` blocks
 * (as many as the chain has) at the chain's base fee, each rewarding `tip` at the 50th percentile and in proportion
 * at the others.
 */
export function feeHistoryAnswer(
  params: readonly unknown[],
  head: bigint,
  baseFee: bigint | undefined,
  tip: bigint,
  history: FakeFeeHistory | undefined,
): Record<string, unknown> {
  const requested = BigInt(String(params[0]))
  const percentiles = ((params[2] ?? []) as number[]).map(BigInt)
  const available = head + 1n
  const count = Number(requested < available ? requested : available)
  const { baseFees, rewards, gasUsedRatio } = history ?? {
    baseFees: Array.from({ length: count + 1 }, () => baseFee ?? 0n),
    rewards: Array.from({ length: count }, () =>
      percentiles.map((percentile) => (tip * percentile) / MEDIAN_PERCENTILE),
    ),
    gasUsedRatio: undefined,
  }
  return {
    oldestBlock: quantityHex(head - BigInt(rewards.length) + 1n),
    baseFeePerGas: baseFees.map(quantityHex),
    gasUsedRatio: gasUsedRatio ?? rewards.map(() => DEFAULT_GAS_USED_RATIO),
    reward: rewards.map((row) => row.map(quantityHex)),
  }
}

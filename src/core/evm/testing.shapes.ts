import { bytesToHex } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { quantityHex } from "./abi"

/** A transaction the fake holds or has mined. `from` is the library's (checksummed) address of the signer. */
export type FakeTx = {
  hash: string
  from: string
  nonce: bigint
  to: string
  value: bigint
  data: string
  gasLimit: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

/** One log of a receipt. */
export type FakeLog = { address: string; topics: string[]; data: string }

/** One EIP-7702 authorization of a transaction, as a node lists it. */
export type FakeAuthorization = {
  chainId: bigint
  address: string
  nonce: bigint
  yParity: number
  r: bigint
  s: bigint
}

/** The outcome of a mined transaction. */
export type FakeReceipt = {
  tx: FakeTx
  blockNumber: bigint
  index: number
  /** 1 for success; 0 for a revert or an out-of-gas, with the fee charged and no effect. */
  status: 0 | 1
  gasUsed: bigint
  effectiveGasPrice: bigint
  /** The transaction's type number (0 legacy, 1 access list, 2 EIP-1559, 3 blob, 4 set code); 2 when absent. */
  type?: number
  logs?: FakeLog[]
  /** The L1 data fee an OP Stack receipt carries. */
  l1Fee?: bigint
  /** The contract the transaction created, which makes its `to` null. */
  creates?: string
  authorizationList?: FakeAuthorization[]
}

/**
 * A mined transaction a test adds with `addTransaction`: only the sender is needed. `to` absent or `null` makes it a
 * creation (of the contract `creates`); `block` is the block it sits in, the latest by default; every other part has
 * a default (a plain transfer of nothing that succeeded, charged the chain's base fee and tip).
 */
export type FakeTxInit = Pick<FakeTx, "from"> &
  Partial<Pick<FakeTx, "hash" | "nonce" | "value" | "data" | "gasLimit" | "maxFeePerGas" | "maxPriorityFeePerGas">> &
  Partial<
    Pick<
      FakeReceipt,
      "status" | "gasUsed" | "effectiveGasPrice" | "type" | "logs" | "l1Fee" | "creates" | "authorizationList"
    >
  > & { to?: string | null; block?: bigint }

const DEFAULT_TYPE = 2
const FIRST_FEE_MARKET_TYPE = 2

/** The hash of block `number`: made from the number alone, so it is the same in every run. */
export function blockHashOf(number: bigint): string {
  return `0x${bytesToHex(keccak_256(new TextEncoder().encode(`block ${number}`)))}`
}

/** The hash of the `serial`th transaction a test added: made from the number alone, so it is the same in every run. */
export function addedTxHashOf(serial: number): string {
  return `0x${bytesToHex(keccak_256(new TextEncoder().encode(`added transaction ${serial}`)))}`
}

export const ZERO_ADDRESS = `0x${"0".repeat(40)}`
export const PLAIN_TRANSFER_GAS = 21_000n

/** Where `addedReceipt` puts a transaction, and what the chain charges by default: the position, a serial for its hash, the base fee plus tip, and the tip. */
export type FakeTxPlace = { blockNumber: bigint; index: number; serial: number; price: bigint; tip: bigint }

/** The receipt of the transaction `init` describes, put at `place`. */
export function addedReceipt(init: FakeTxInit, place: FakeTxPlace): FakeReceipt {
  const gasUsed = init.gasUsed ?? PLAIN_TRANSFER_GAS
  const effectiveGasPrice = init.effectiveGasPrice ?? place.price
  const tx: FakeTx = {
    hash: init.hash ?? addedTxHashOf(place.serial),
    from: init.from,
    nonce: init.nonce ?? 0n,
    to: init.to ?? init.creates ?? ZERO_ADDRESS,
    value: init.value ?? 0n,
    data: init.data ?? "0x",
    gasLimit: init.gasLimit ?? 2n * gasUsed,
    maxFeePerGas: init.maxFeePerGas ?? effectiveGasPrice,
    maxPriorityFeePerGas: init.maxPriorityFeePerGas ?? place.tip,
  }
  const { status = 1, type, logs, l1Fee, creates, authorizationList } = init
  const { blockNumber, index } = place
  return { tx, blockNumber, index, status, gasUsed, effectiveGasPrice, type, logs, l1Fee, creates, authorizationList }
}

function authorizationObject(item: FakeAuthorization): Record<string, string> {
  return {
    chainId: quantityHex(item.chainId),
    address: item.address,
    nonce: quantityHex(item.nonce),
    yParity: quantityHex(BigInt(item.yParity)),
    r: quantityHex(item.r),
    s: quantityHex(item.s),
  }
}

/** `tx` as `eth_getTransactionByHash` answers it; the block fields are null until it is mined. */
export function transactionObject(tx: FakeTx, chainId: number, receipt?: FakeReceipt): Record<string, unknown> {
  const type = receipt?.type ?? DEFAULT_TYPE
  return {
    hash: tx.hash,
    from: tx.from,
    to: receipt?.creates === undefined ? tx.to : null,
    nonce: quantityHex(tx.nonce),
    value: quantityHex(tx.value),
    input: tx.data,
    gas: quantityHex(tx.gasLimit),
    gasPrice: quantityHex(receipt?.effectiveGasPrice ?? tx.maxFeePerGas),
    ...(type >= FIRST_FEE_MARKET_TYPE
      ? { maxFeePerGas: quantityHex(tx.maxFeePerGas), maxPriorityFeePerGas: quantityHex(tx.maxPriorityFeePerGas) }
      : {}),
    type: quantityHex(BigInt(type)),
    chainId: quantityHex(BigInt(chainId)),
    accessList: [],
    ...(receipt?.authorizationList ? { authorizationList: receipt.authorizationList.map(authorizationObject) } : {}),
    blockNumber: receipt ? quantityHex(receipt.blockNumber) : null,
    blockHash: receipt ? blockHashOf(receipt.blockNumber) : null,
    transactionIndex: receipt ? quantityHex(BigInt(receipt.index)) : null,
  }
}

/** `receipt` as `eth_getTransactionReceipt` answers it. */
export function receiptObject(receipt: FakeReceipt): Record<string, unknown> {
  const { tx } = receipt
  const blockHash = blockHashOf(receipt.blockNumber)
  return {
    transactionHash: tx.hash,
    transactionIndex: quantityHex(BigInt(receipt.index)),
    blockHash,
    blockNumber: quantityHex(receipt.blockNumber),
    from: tx.from,
    to: receipt.creates === undefined ? tx.to : null,
    status: receipt.status === 1 ? "0x1" : "0x0",
    gasUsed: quantityHex(receipt.gasUsed),
    cumulativeGasUsed: quantityHex(receipt.gasUsed),
    effectiveGasPrice: quantityHex(receipt.effectiveGasPrice),
    type: quantityHex(BigInt(receipt.type ?? DEFAULT_TYPE)),
    contractAddress: receipt.creates ?? null,
    ...(receipt.l1Fee === undefined ? {} : { l1Fee: quantityHex(receipt.l1Fee) }),
    logs: (receipt.logs ?? []).map((log, index) => ({
      ...log,
      blockNumber: quantityHex(receipt.blockNumber),
      blockHash,
      transactionHash: tx.hash,
      transactionIndex: quantityHex(BigInt(receipt.index)),
      logIndex: quantityHex(BigInt(index)),
      removed: false,
    })),
    logsBloom: `0x${"0".repeat(512)}`,
  }
}

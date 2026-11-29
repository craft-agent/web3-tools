import type { JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import { bytesOfHex } from "./abi"
import { addressOrNull } from "./abi.sources.types"
import { HASH_PATTERN } from "./block"
import { txTypeName, type TxTypeName } from "./read.format"
import { notAnswer, optionalQuantity, parseQuantity } from "./reads"
import { minedReceiptOf, type MinedReceipt } from "./send.lookup"

/** One EIP-7702 authorization as the node lists it, with its signature. */
export type NodeAuthorization = {
  chainId: bigint
  address: string
  nonce: bigint
  yParity: number
  r: bigint
  s: bigint
}

/** The transaction as the node gives it: what was signed, not what happened. */
export type NodeTransaction = {
  type: TxTypeName
  from: string
  /** `null` when it creates a contract. */
  to: string | null
  nonce: bigint
  value: bigint
  /** `0x` hex. */
  data: string
  gasLimit: bigint
  gasPrice: bigint | null
  authorizations: NodeAuthorization[] | null
}

/** One log of a receipt. */
export type ReceiptLog = { index: number; address: string; topics: string[]; data: string }

/** The receipt as the node gives it. */
export type NodeReceipt = MinedReceipt & {
  position: number
  gasUsed: bigint
  /** `null` from a node that does not give it. */
  effectiveGasPrice: bigint | null
  contractAddress: string | null
  /** The L1 data fee an OP Stack node adds to its receipts; `null` where there is none. */
  l1Fee: bigint | null
  logs: ReceiptLog[]
}

function addressOf(client: JsonRpcClient, value: unknown, method: string): string {
  const address = addressOrNull(value)
  if (address === null) throw notAnswer(client, method, "an address")
  return address
}

function authorizationOf(client: JsonRpcClient, item: unknown): NodeAuthorization {
  const method = "eth_getTransactionByHash"
  if (!isPlainObject(item)) throw notAnswer(client, method, "an authorization")
  return {
    chainId: parseQuantity(client, item.chainId, "the authorization's chainId"),
    address: addressOf(client, item.address, method),
    nonce: parseQuantity(client, item.nonce, "the authorization's nonce"),
    yParity: Number(parseQuantity(client, item.yParity ?? item.v, "the authorization's yParity")),
    r: parseQuantity(client, item.r, "the authorization's r"),
    s: parseQuantity(client, item.s, "the authorization's s"),
  }
}

/** The base fee per gas of the block `tag` (a hex quantity) names; `null` for a block that has none. */
export async function blockBaseFee(client: JsonRpcClient, tag: string): Promise<bigint | null> {
  const block = await client.call<unknown>("eth_getBlockByNumber", [tag, false])
  if (!isPlainObject(block)) throw notAnswer(client, "eth_getBlockByNumber", "a block")
  return optionalQuantity(client, block.baseFeePerGas, "the block's baseFeePerGas")
}

/** The transaction `answer` of `eth_getTransactionByHash` holds; anything else is `upstream_error`. */
export function parseNodeTransaction(client: JsonRpcClient, answer: unknown): NodeTransaction {
  const method = "eth_getTransactionByHash"
  if (!isPlainObject(answer)) throw notAnswer(client, method, "a transaction")
  const data = answer.input ?? answer.data
  if (bytesOfHex(data) === undefined) throw notAnswer(client, method, "a transaction")
  return {
    type: txTypeName(answer.type),
    from: addressOf(client, answer.from, method),
    to: answer.to === null || answer.to === undefined ? null : addressOf(client, answer.to, method),
    nonce: parseQuantity(client, answer.nonce, "the transaction's nonce"),
    value: parseQuantity(client, answer.value, "the transaction's value"),
    data: (data as string).toLowerCase(),
    gasLimit: parseQuantity(client, answer.gas, "the transaction's gas"),
    gasPrice: optionalQuantity(client, answer.gasPrice, "the transaction's gasPrice"),
    authorizations: Array.isArray(answer.authorizationList)
      ? answer.authorizationList.map((item) => authorizationOf(client, item))
      : null,
  }
}

function logOf(client: JsonRpcClient, item: unknown, index: number): ReceiptLog {
  const method = "eth_getTransactionReceipt"
  if (
    !isPlainObject(item) ||
    !Array.isArray(item.topics) ||
    !item.topics.every((topic) => typeof topic === "string" && HASH_PATTERN.test(topic)) ||
    bytesOfHex(item.data) === undefined
  ) {
    throw notAnswer(client, method, "a log")
  }
  return {
    index,
    address: addressOf(client, item.address, method),
    topics: (item.topics as string[]).map((topic) => topic.toLowerCase()),
    data: (item.data as string).toLowerCase(),
  }
}

/** The receipt `answer` of `eth_getTransactionReceipt` holds; anything else is `upstream_error`. */
export function parseNodeReceipt(client: JsonRpcClient, answer: unknown): NodeReceipt {
  const mined = minedReceiptOf(client, answer)
  const receipt = answer as Record<string, unknown>
  if (!Array.isArray(receipt.logs)) throw notAnswer(client, "eth_getTransactionReceipt", "a receipt")
  return {
    ...mined,
    position: Number(parseQuantity(client, receipt.transactionIndex, "the receipt's transactionIndex")),
    gasUsed: parseQuantity(client, receipt.gasUsed, "the receipt's gasUsed"),
    effectiveGasPrice: optionalQuantity(client, receipt.effectiveGasPrice, "the receipt's effectiveGasPrice"),
    contractAddress: receipt.contractAddress
      ? addressOf(client, receipt.contractAddress, "eth_getTransactionReceipt")
      : null,
    l1Fee: optionalQuantity(client, receipt.l1Fee, "the receipt's l1Fee"),
    logs: receipt.logs.map((log, index) => logOf(client, log, index)),
  }
}

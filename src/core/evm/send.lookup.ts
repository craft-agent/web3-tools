import type { EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import type { JsonRpcClient } from "../rpc/client"
import { isPlainObject } from "../rpc/mask"
import type { Lookup } from "../write/wait"
import { notAnswer, parseQuantity } from "./reads"

/** The result of a transaction that landed: whether it succeeded, and its block. */
export type MinedReceipt = { status: 0 | 1; block: bigint }

/** The transaction's page on the chain's block explorer. */
export function transactionUrl(chain: EvmChain, hash: string): string {
  return `${chain.explorer}/tx/${hash}`
}

/** The refusal for a send whose sender still has a transaction the node holds without a result: `stale`, nothing was sent. */
export function stillWaiting(chain: EvmChain, hash: string): ToolError {
  return new ToolError(
    "stale",
    `The earlier send ${hash} on ${chain.name} is still waiting to land, so nothing was sent. Wait for it, and check the hash with web3_evm_read (method transaction, chain ${chain.key}) or on the explorer: ${transactionUrl(chain, hash)}.`,
  )
}

/** The status and block of `answer`, an `eth_getTransactionReceipt` answer that is not `null`; anything else is `upstream_error`. */
export function minedReceiptOf(client: JsonRpcClient, answer: unknown): MinedReceipt {
  if (!isPlainObject(answer)) throw notAnswer(client, "eth_getTransactionReceipt", "a receipt")
  const status = parseQuantity(client, answer.status, "the receipt's status")
  if (status !== 0n && status !== 1n) throw notAnswer(client, "eth_getTransactionReceipt", "a status of 0 or 1")
  return {
    status: status === 1n ? 1 : 0,
    block: parseQuantity(client, answer.blockNumber, "the receipt's blockNumber"),
  }
}

/** The receipt of the transaction `hash`; `null` while the node has none. */
export async function findReceipt(client: JsonRpcClient, hash: string): Promise<MinedReceipt | null> {
  const answer = await client.call<unknown>("eth_getTransactionReceipt", [hash])
  return answer === null ? null : minedReceiptOf(client, answer)
}

/** What a row's transaction landed as, from its receipt on `client`'s node; `null` while the node has none. */
export function lookupReceipt(client: JsonRpcClient): Lookup {
  return async (row) => {
    const receipt = await findReceipt(client, row.hash)
    if (receipt === null) return null
    return { outcome: receipt.status === 1 ? "confirmed" : "failed", block: String(receipt.block) }
  }
}

/** Whether the node knows the transaction `hash`, mined or waiting in its pool. */
export async function holdsTransaction(client: JsonRpcClient, hash: string): Promise<boolean> {
  const answer = await client.call<unknown>("eth_getTransactionByHash", [hash])
  if (answer === null) return false
  if (!isPlainObject(answer)) throw notAnswer(client, "eth_getTransactionByHash", "a transaction")
  return true
}

import type { z } from "zod"
import type { EvmChain } from "../chains/evm"
import { gweiText, nativeText } from "./read.format"
import type { NodeReceipt, NodeTransaction } from "./read.transaction.node"
import type { transactionSchema } from "./read.transaction.schema"

type Schema = z.output<typeof transactionSchema>

/** What the gas and the fee of a transaction come to, and which fee parts the chain has that the receipt does not give. */
export type FeeReading = {
  gas: NonNullable<Schema["gas"]>
  fee: NonNullable<Schema["fee"]> | null
  /** What the sender paid, in wei; 0 while pending and when the receipt gives no price. */
  paid: bigint
  notRead: ("fees" | "l1_data_fee" | "operator_fee")[]
}

/** The fee models whose receipts carry an L1 data fee, and those that also charge an operator fee. */
const HAS_L1_DATA_FEE = new Set(["op", "mantle", "scroll"])
const HAS_OPERATOR_FEE = new Set(["op", "mantle"])

/**
 * The gas of `tx` and, once it has a `receipt`, the fee it paid: the gas used at the effective price (the receipt's, or
 * the transaction's own on a node that gives none) and the L1 data fee the receipt gives. `baseFee` is its block's base
 * fee per gas, `null` for a block without one: nothing is then burned and the whole price is the tip. The operator
 * fee is never priced here: its scalars are in the receipt, but only an oracle read prices them, so a chain that has one
 * names it in `notRead`.
 */
export function readFees(
  chain: EvmChain,
  tx: NodeTransaction,
  receipt: NodeReceipt | undefined,
  baseFee: bigint | null,
): FeeReading {
  const price = receipt ? (receipt.effectiveGasPrice ?? tx.gasPrice) : null
  const gas = {
    limit: String(tx.gasLimit),
    used: receipt ? String(receipt.gasUsed) : null,
    price_gwei: price === null ? null : gweiText(price),
    base_fee_gwei: receipt && baseFee !== null ? gweiText(baseFee) : null,
  }
  if (!receipt) return { gas, fee: null, paid: 0n, notRead: [] }
  const notRead: FeeReading["notRead"] = []
  if (HAS_L1_DATA_FEE.has(chain.fee) && receipt.l1Fee === null) notRead.push("l1_data_fee")
  if (HAS_OPERATOR_FEE.has(chain.fee)) notRead.push("operator_fee")
  if (price === null) return { gas, fee: null, paid: 0n, notRead: [...notRead, "fees"] }
  const execution = receipt.gasUsed * price
  const burned = (baseFee ?? 0n) * receipt.gasUsed
  const paid = execution + (receipt.l1Fee ?? 0n)
  const fee = {
    total: nativeText(chain, paid),
    burned: nativeText(chain, burned),
    priority: nativeText(chain, execution > burned ? execution - burned : 0n),
    l1_data: receipt.l1Fee === null ? null : nativeText(chain, receipt.l1Fee),
  }
  return { gas, fee, paid, notRead }
}

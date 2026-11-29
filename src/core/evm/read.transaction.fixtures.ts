import { encodeCall } from "./abi.codec"
import { parseSignature } from "./abi.signature"
import { setupRead } from "./read.fixtures"
import type { FakeTxInit } from "./testing"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

export const GWEI = 10n ** 9n

/** The sender and the recipient of the transactions the tests add. */
export const ALICE = HARDHAT_ADDRESS_0
export const BOB = HARDHAT_ADDRESS_1

/** The block the transactions land in: five blocks behind the fake's head. */
export const TX_BLOCK = 95n

/** The calldata of `transfer(to, amount)`. */
export const transferData = (to: string, amount: bigint) =>
  encodeCall(parseSignature("transfer(address,uint256)"), [to, amount.toString()])

/** A fake chain, the fake services and a `read` of one transaction; `add` mines a transaction into `TX_BLOCK` and returns its hash. */
export function setupTransaction(chain = "ethereum") {
  const rig = setupRead(chain)
  rig.fake.baseFee = 10n * GWEI
  const add = (init: Partial<FakeTxInit> = {}): string =>
    rig.fake.addTransaction({ from: ALICE, to: BOB, block: TX_BLOCK, effectiveGasPrice: 20n * GWEI, ...init }).tx.hash
  const read = async (hash: string) => (await rig.call({ method: "transaction", hash })).transaction!
  return { ...rig, add, read }
}

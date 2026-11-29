import { Transaction } from "micro-eth-signer"
import type { FakeRpcAnswer } from "../rpc/testing"
import { nodeError } from "./testing.answers"
import type { FakeTx } from "./testing.shapes"

/** A replacement must raise both fees to this many percent of the old ones. */
const REPLACEMENT_PERCENT = 110n

/** The transaction in `raw` as the fake holds it, or the error a node answers for a raw transaction it refuses. */
export function decodeRawTransaction(raw: unknown, chainId: number): FakeTx | FakeRpcAnswer {
  let decoded
  let from
  try {
    decoded = Transaction.fromHex(String(raw))
    from = decoded.recoverSender().address
  } catch {
    return nodeError("invalid transaction")
  }
  const fields = decoded.raw
  if (decoded.type !== "eip1559" || !("maxFeePerGas" in fields) || fields.to === undefined) {
    return nodeError("transaction type not supported")
  }
  if (Number(fields.chainId) !== chainId) {
    return nodeError(`invalid sender: invalid chain id for signer, have ${fields.chainId} want ${chainId}`)
  }
  const { nonce, to, value, data, gasLimit, maxFeePerGas, maxPriorityFeePerGas } = fields
  return { hash: decoded.hash, from, nonce, to, value, data, gasLimit, maxFeePerGas, maxPriorityFeePerGas }
}

/** Whether `replacement` raises both fees of `old` enough for a node to take it in its place. */
export function isBump(old: FakeTx, replacement: FakeTx): boolean {
  const raises = (before: bigint, after: bigint) => after * 100n >= before * REPLACEMENT_PERCENT
  return (
    raises(old.maxFeePerGas, replacement.maxFeePerGas) &&
    raises(old.maxPriorityFeePerGas, replacement.maxPriorityFeePerGas)
  )
}

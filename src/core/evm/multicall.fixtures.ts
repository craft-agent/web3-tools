import { word } from "./abi"
import type { BatchCall, CallResult } from "./multicall"
import { FakeEvmChain } from "./testing"
import { balanceOfCall } from "./views"

export const TOKEN_ADDRESS = "0x2222222222222222222222222222222222222222"

/** The block every read of these tests is pinned to: 90, as the hex quantity `resolveBlock` gives. */
export const PINNED = "0x5a"

/** A call no ERC-20 answers: it reverts. */
export const REVERTING_CALL: BatchCall = { to: TOKEN_ADDRESS, data: "0xdeadbeef" }

/** The address numbered `index`. */
export function owner(index: number): string {
  return `0x${(index + 1).toString(16).padStart(40, "0")}`
}

/** A fake of `chain` whose `TOKEN_ADDRESS` holds `100 + index` of the owners from 0 to `count - 1`. */
export function chainWithTokens(chain = "base", count = 3): FakeEvmChain {
  const fake = new FakeEvmChain(chain)
  const balances = Object.fromEntries(Array.from({ length: count }, (_, index) => [owner(index), 100n + BigInt(index)]))
  fake.addErc20(TOKEN_ADDRESS, { balances })
  return fake
}

/** The `balanceOf` call of the owner numbered `index`. */
export function balanceCall(index: number): BatchCall {
  return { to: TOKEN_ADDRESS, data: balanceOfCall(owner(index)) }
}

/** What `balanceCall(index)` answers on `chainWithTokens`. */
export function balanceResult(index: number): CallResult {
  return { ok: true, data: `0x${word(100n + BigInt(index))}` }
}

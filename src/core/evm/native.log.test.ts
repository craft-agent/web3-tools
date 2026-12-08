import { describe, expect, test } from "bun:test"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { isNativeLogEmitter, isNativeTransferLog } from "./native.log"
import { erc721TransferLog, nativeTransferLog, TOPICS, transferLog } from "./read.fixtures"
import { ALICE, BOB } from "./read.transaction.fixtures"

const TOKEN = "0x1111111111111111111111111111111111111111"

describe("a chain's own log of a native transfer", () => {
  test("the system address is the emitter in any letter case, and no other address is", () => {
    for (const address of [
      NATIVE_TRANSFER_LOG_ADDRESS,
      NATIVE_TRANSFER_LOG_ADDRESS.toLowerCase(),
      `0x${NATIVE_TRANSFER_LOG_ADDRESS.slice(2).toUpperCase()}`,
    ]) {
      expect(isNativeLogEmitter(address)).toBe(true)
    }
    expect(isNativeLogEmitter(TOKEN)).toBe(false)
    expect(isNativeLogEmitter(`0x${"f".repeat(40)}`)).toBe(false)
  })

  test("a three-topic Transfer from the system address is one", () => {
    expect(isNativeTransferLog(nativeTransferLog(ALICE, BOB, 1n))).toBe(true)
    expect(
      isNativeTransferLog({ ...nativeTransferLog(ALICE, BOB, 1n), address: NATIVE_TRANSFER_LOG_ADDRESS.toLowerCase() }),
    ).toBe(true)
  })

  test("a four-topic Transfer, another event, and the same log from another address are not", () => {
    expect(isNativeTransferLog(erc721TransferLog(NATIVE_TRANSFER_LOG_ADDRESS, ALICE, BOB, 1n))).toBe(false)
    expect(
      isNativeTransferLog({ ...nativeTransferLog(ALICE, BOB, 1n), topics: [TOPICS.deposit, ...nativeTopics()] }),
    ).toBe(false)
    expect(isNativeTransferLog(transferLog(TOKEN, ALICE, BOB, 1n))).toBe(false)
  })
})

function nativeTopics(): string[] {
  return nativeTransferLog(ALICE, BOB, 1n).topics.slice(1)
}

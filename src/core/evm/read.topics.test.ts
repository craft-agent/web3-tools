import { bytesToHex } from "@noble/curves/utils.js"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { describe, expect, test } from "bun:test"
import { EVENT_TOPICS } from "./read.topics"
import { selectorOf } from "./testing"
import { NAME_CALL, permit2AllowanceCall, VIEW_SELECTORS } from "./views"

const topicOf = (signature: string) => `0x${bytesToHex(keccak_256(new TextEncoder().encode(signature)))}`

describe("the events and selectors the log reads use", () => {
  test("each event's first topic is the hash of its canonical signature", () => {
    expect(EVENT_TOPICS).toEqual({
      transfer: topicOf("Transfer(address,address,uint256)"),
      transferSingle: topicOf("TransferSingle(address,address,address,uint256,uint256)"),
      transferBatch: topicOf("TransferBatch(address,address,address,uint256[],uint256[])"),
      approval: topicOf("Approval(address,address,uint256)"),
      approvalForAll: topicOf("ApprovalForAll(address,address,bool)"),
      permit2Approval: topicOf("Approval(address,address,address,uint160,uint48)"),
      permit2Permit: topicOf("Permit(address,address,address,uint160,uint48,uint48)"),
    })
  })

  test("the well-known ones are the ones every explorer shows", () => {
    expect(EVENT_TOPICS.transfer).toBe("0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef")
    expect(EVENT_TOPICS.approval).toBe("0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925")
    expect(EVENT_TOPICS.approvalForAll).toBe("0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31")
  })

  test("the selectors of name() and of Permit2's allowance are those of their signatures", () => {
    expect(VIEW_SELECTORS.name).toBe(selectorOf("name()"))
    expect(VIEW_SELECTORS.permit2Allowance).toBe(selectorOf("allowance(address,address,address)"))
    expect(NAME_CALL).toBe(`0x${selectorOf("name()")}`)
    const zero = `0x${"0".repeat(40)}`
    expect(permit2AllowanceCall(zero, zero, zero)).toBe(
      `0x${selectorOf("allowance(address,address,address)")}${"0".repeat(192)}`,
    )
  })
})

import { describe, expect, test } from "bun:test"
import { KNOWN_ABI, knownEvents, knownFunction } from "./abi.known"
import { canonicalSignature, itemSelector, itemTopic } from "./abi.signature"

const EVENT_TOPICS: Record<string, string> = {
  "Transfer(address,address,uint256)": "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  "Approval(address,address,uint256)": "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
  "ApprovalForAll(address,address,bool)": "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31",
  "TransferSingle(address,address,address,uint256,uint256)":
    "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62",
  "TransferBatch(address,address,address,uint256[],uint256[])":
    "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb",
  "URI(string,uint256)": "0x6bb7ff708619ba0610cba295a58592e0451dee2622938c8755667688daf3529b",
  "Deposit(address,uint256)": "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c",
  "Withdrawal(address,uint256)": "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65",
  "OwnershipTransferred(address,address)": "0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0",
  "RoleGranted(bytes32,address,address)": "0x2f8788117e7eff1d82e926ec794901d17c78024a50270940304540a733656f0d",
  "RoleRevoked(bytes32,address,address)": "0xf6391f5c32d9c69d2a47ea670b442974b53935d1edc7fd64eb21e047a839171b",
  "Paused(address)": "0x62e78cea01bee320cd4e420270b5ea74000d11b0c9f74754ebdbfc544b05a258",
  "Unpaused(address)": "0x5db9ee0a495bf2e6ff9c91a7834c1ba4fdd244a5e8aa4e537bd38aeae4b073aa",
  "Upgraded(address)": "0xbc7cd75a20ee27fd9adebab32041f755214dbc6bffa90cc0225b39da2e5c2d3b",
  "AdminChanged(address,address)": "0x7e644d79422f17c01e4894b5f4f588d331ebfa28653d42ae832dc59e38c9798f",
  "BeaconUpgraded(address)": "0x1cf3b03a6cf19fa2baba4df148e9dcabedea7f8a5c07840e207e5c089be95d3e",
  "Approval(address,address,address,uint160,uint48)":
    "0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b",
}

const FUNCTION_SELECTORS: Record<string, string> = {
  "transfer(address,uint256)": "0xa9059cbb",
  "transferFrom(address,address,uint256)": "0x23b872dd",
  "approve(address,uint256)": "0x095ea7b3",
  "balanceOf(address)": "0x70a08231",
  "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)": "0xd505accf",
  "nonces(address)": "0x7ecebe00",
  "safeTransferFrom(address,address,uint256,bytes)": "0xb88d4fde",
  "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)": "0x2eb2c2d6",
  "aggregate3((address,bool,bytes)[])": "0x82ad56cb",
  "deposit()": "0xd0e30db0",
  "withdraw(uint256)": "0x2e1a7d4d",
  "owner()": "0x8da5cb5b",
  "transferOwnership(address)": "0xf2fde38b",
  "hasRole(bytes32,address)": "0x91d14854",
  "paused()": "0x5c975abb",
}

describe("KNOWN_ABI", () => {
  test("holds every standard item with its known topic", () => {
    for (const [signature, topic] of Object.entries(EVENT_TOPICS)) {
      const found = KNOWN_ABI.find(({ item }) => item.type === "event" && canonicalSignature(item) === signature)
      expect(found?.item ? itemTopic(found.item) : undefined).toBe(topic)
    }
  })

  test("holds every standard function with its known selector", () => {
    for (const [signature, selector] of Object.entries(FUNCTION_SELECTORS)) {
      const found = KNOWN_ABI.find(({ item }) => item.type === "function" && canonicalSignature(item) === signature)
      expect(found?.item ? itemSelector(found.item) : undefined).toBe(selector)
    }
  })

  test("is all of source known", () => {
    expect(KNOWN_ABI.every(({ source }) => source === "known")).toBe(true)
  })

  test("names a selector that two standards share as the first, ERC-20", () => {
    expect(knownFunction("0x23b872dd")?.inputs.map(({ name }) => name)).toEqual(["from", "to", "value"])
    expect(knownFunction("0x095ea7b3")?.inputs.map(({ name }) => name)).toEqual(["spender", "value"])
  })

  test("tells an event two standards share by its indexed fields", () => {
    const transfers = knownEvents(EVENT_TOPICS["Transfer(address,address,uint256)"] as string)
    expect(transfers.map((item) => item.inputs.filter((param) => param.indexed).length)).toEqual([2, 3])
    expect(knownEvents(EVENT_TOPICS["ApprovalForAll(address,address,bool)"] as string)).toHaveLength(1)
    expect(knownEvents(`0x${"00".repeat(32)}`)).toEqual([])
  })
})

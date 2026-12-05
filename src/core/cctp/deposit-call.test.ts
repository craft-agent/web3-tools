import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { CCTP_FAST_FINALITY, CCTP_MESSENGER_V2, cctpRoute } from "../chains/cctp"
import { HYPEREVM } from "../chains/hyperevm"
import { addressWord } from "../evm/abi"
import { decodeCall } from "../evm/abi.codec"
import { parseSignature } from "../evm/abi.signature"
import { depositForBurnCall } from "./deposit-call"
import { hookData } from "./hook"

const SIGNATURE = "depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"
const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const BASE_SEPOLIA = cctpRoute("testnet", "base-sepolia")

const ITEM = parseSignature(`function ${SIGNATURE}`)

function callOf(changes: Partial<Parameters<typeof depositForBurnCall>[0]> = {}): string {
  return depositForBurnCall({
    network: "testnet",
    usdc: BASE_SEPOLIA.usdc,
    amount: 12_345_678n,
    maxCircleFee: 300_000n,
    account: ACCOUNT,
    balance: "perp",
    ...changes,
  })
}

describe("the calldata of depositForBurnWithHook", () => {
  test("starts with the selector of the signature's Keccak-256, 0x779b432d", () => {
    const hash = bytesToHex(keccak_256(new TextEncoder().encode(SIGNATURE)))
    expect(hash.slice(0, 8)).toBe("779b432d")
    expect(callOf().startsWith("0x779b432d")).toBe(true)
  })

  test("carries each field as the burn needs it, read back by the repository's decoder", () => {
    const forwarder = `0x${addressWord(HYPEREVM.testnet.cctpForwarder)}`
    const decoded = decodeCall(ITEM, callOf())
    expect(decoded?.trailing).toBeUndefined()
    expect(decoded?.inputs.map(({ type, value }) => [type, value])).toEqual([
      ["uint256", "12345678"], // amount
      ["uint32", "19"], // destinationDomain
      ["bytes32", forwarder], // mintRecipient
      ["address", BASE_SEPOLIA.usdc], // burnToken
      ["bytes32", forwarder], // destinationCaller
      ["uint256", "300000"], // maxFee
      ["uint32", String(CCTP_FAST_FINALITY)], // minFinalityThreshold
      ["bytes", hookData(ACCOUNT, "perp")], // hookData
    ])
    expect(CCTP_FAST_FINALITY).toBe(1000)
  })

  test("the mint's recipient and the destination's caller are the forwarder of the network's HyperEVM, left-padded, on both networks", () => {
    for (const network of ["mainnet", "testnet"] as const) {
      const route = cctpRoute(network, network === "mainnet" ? "base" : "base-sepolia")
      const inputs = decodeCall(ITEM, callOf({ network, usdc: route.usdc }))!.inputs
      const forwarder = `0x${addressWord(HYPEREVM[network].cctpForwarder)}`
      expect(inputs[2]?.value).toBe(forwarder)
      expect(inputs[4]?.value).toBe(forwarder)
      expect(inputs[1]?.value).toBe(String(HYPEREVM[network].cctpDomain))
      expect(inputs[3]?.value).toBe(route.usdc)
    }
  })

  test("the hook names the account and the balance the call chose, and nothing else varies", () => {
    const perp = decodeCall(ITEM, callOf({ balance: "perp" }))!.inputs
    const spot = decodeCall(ITEM, callOf({ balance: "spot" }))!.inputs
    expect(perp[7]?.value).toBe(hookData(ACCOUNT, "perp"))
    expect(spot[7]?.value).toBe(hookData(ACCOUNT, "spot"))
    expect(perp.slice(0, 7)).toEqual(spot.slice(0, 7))
  })

  test("is the same call for the same arguments, and the messenger is never part of it", () => {
    expect(callOf()).toBe(callOf())
    expect(callOf().toLowerCase()).not.toContain(CCTP_MESSENGER_V2.testnet.slice(2).toLowerCase())
  })

  test("refuses an amount no word holds, and an account that is no address", () => {
    expect(() => callOf({ amount: 2n ** 256n })).toThrow()
    expect(() => callOf({ account: "main" })).toThrow()
  })
})

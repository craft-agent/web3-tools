import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import {
  CCTP_CHAINS,
  CCTP_FAST_FINALITY,
  CCTP_IRIS_API,
  CCTP_MESSENGER_V2,
  CIRCLE_SERVICE_NAME,
  cctpRoute,
  cctpRoutes,
} from "./cctp"
import { EVM_CHAINS, evmChain } from "./evm"
import { HYPEREVM } from "./hyperevm"

const MAINNET_KEYS = ["ethereum", "avalanche", "optimism", "arbitrum", "base", "polygon"]
const TESTNET_KEYS = [
  "sepolia",
  "avalanche-fuji",
  "optimism-sepolia",
  "arbitrum-sepolia",
  "base-sepolia",
  "polygon-amoy",
]

describe("the CCTP table", () => {
  test("every chain is one of the EVM table, once", () => {
    const keys = CCTP_CHAINS.map((entry) => entry.key as string)
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys)
      expect(
        EVM_CHAINS.some((chain) => chain.key === key),
        key,
      ).toBe(true)
  })

  test("holds six mainnet chains and the six testnets that pair with them", () => {
    expect(CCTP_CHAINS.map((entry) => entry.key)).toEqual([...MAINNET_KEYS, ...TESTNET_KEYS] as never)
    for (const key of TESTNET_KEYS) expect(evmChain(key).testnet).toBe(true)
    for (const key of MAINNET_KEYS) expect(evmChain(key).testnet).toBe(false)
  })

  test("each chain has Circle's domain, and a testnet has its mainnet's", () => {
    const domains = Object.fromEntries(CCTP_CHAINS.map((entry) => [entry.key, entry.domain]))
    expect(domains).toEqual({
      ethereum: 0,
      avalanche: 1,
      optimism: 2,
      arbitrum: 3,
      base: 6,
      polygon: 7,
      sepolia: 0,
      "avalanche-fuji": 1,
      "optimism-sepolia": 2,
      "arbitrum-sepolia": 3,
      "base-sepolia": 6,
      "polygon-amoy": 7,
    })
    for (const entry of CCTP_CHAINS) {
      const { mainnet } = evmChain(entry.key)
      if (mainnet !== undefined) expect(entry.domain).toBe(domains[mainnet])
    }
  })

  test("every address is a valid EIP-55 address, and each chain's USDC is its own", () => {
    const usdc = CCTP_CHAINS.map((entry) => entry.usdc)
    for (const address of [...usdc, ...Object.values(CCTP_MESSENGER_V2)]) {
      expect(parseEvmAddress(address)).toBe(address)
    }
    expect(new Set(usdc).size).toBe(usdc.length)
  })

  test("the TokenMessengerV2 of each network is as Circle publishes it", () => {
    expect(CCTP_MESSENGER_V2).toEqual({
      mainnet: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
      testnet: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    })
  })
})

describe("Circle's service", () => {
  test("has an Iris API for each network, the sandbox's for testnet, and is asked for fast finality", () => {
    expect(CCTP_IRIS_API).toEqual({
      mainnet: "https://iris-api.circle.com",
      testnet: "https://iris-api-sandbox.circle.com",
    })
    expect(CIRCLE_SERVICE_NAME).toBe("Circle")
    expect(CCTP_FAST_FINALITY).toBe(1000)
  })

  test("HyperEVM's CCTP domain, which the quote is asked for, is 19 on both networks", () => {
    expect(HYPEREVM.mainnet.cctpDomain).toBe(19)
    expect(HYPEREVM.testnet.cctpDomain).toBe(19)
  })
})

describe("cctpRoute", () => {
  test("a mainnet chain pairs with mainnet and a testnet chain with testnet", () => {
    expect(cctpRoutes("mainnet").map((route) => route.key)).toEqual(MAINNET_KEYS as never)
    expect(cctpRoutes("testnet").map((route) => route.key)).toEqual(TESTNET_KEYS as never)
    expect(cctpRoute("mainnet", "base")).toMatchObject({ domain: 6, chain: { chainId: 8453 } })
    expect(cctpRoute("testnet", "base-sepolia")).toMatchObject({ domain: 6, chain: { chainId: 84532 } })
  })

  test("the wrong pairing and a chain not in the table are invalid_argument, listing the chains that work", () => {
    const cases: [string, string, string[]][] = [
      ["mainnet", "base-sepolia", MAINNET_KEYS],
      ["testnet", "base", TESTNET_KEYS],
      ["mainnet", "bnb", MAINNET_KEYS],
      ["testnet", "", TESTNET_KEYS],
    ]
    for (const [network, key, working] of cases) {
      try {
        cctpRoute(network, key)
        throw new Error("expected a refusal")
      } catch (error) {
        expect(isToolError(error) && error.code).toBe("invalid_argument")
        expect((error as Error).message).toContain(working.join(", "))
      }
    }
  })

  test("a network that is not in the table is refused", () => {
    expect(() => cctpRoute("devnet", "base")).toThrow("mainnet, testnet")
  })
})

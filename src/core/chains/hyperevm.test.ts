import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import { evmEndpoint } from "../rpc/providers"
import { EVM_CHAINS } from "./evm"
import { HYPEREVM, hyperEvm } from "./hyperevm"
import { HYPERLIQUID_NETWORK_KEYS } from "./hyperliquid"

describe("the HyperEVM table", () => {
  test("holds one entry for each Hyperliquid network, keyed by the network's key", () => {
    expect(Object.keys(HYPEREVM)).toEqual([...HYPERLIQUID_NETWORK_KEYS])
    for (const key of HYPERLIQUID_NETWORK_KEYS) expect(HYPEREVM[key].key).toBe(key)
  })

  test("mainnet is chain 999 and testnet 998, both CCTP domain 19, named as messages name them", () => {
    expect(HYPEREVM.mainnet).toMatchObject({ chainId: 999, name: "HyperEVM", cctpDomain: 19 })
    expect(HYPEREVM.testnet).toMatchObject({ chainId: 998, name: "HyperEVM Testnet", cctpDomain: 19 })
  })

  test("is no part of the EVM table, which a call names chains from", () => {
    const keys = EVM_CHAINS.map((chain) => chain.key as string)
    const ids = EVM_CHAINS.map((chain) => chain.chainId)
    for (const evm of Object.values(HYPEREVM)) {
      expect(keys).not.toContain(evm.key)
      expect(ids).not.toContain(evm.chainId)
    }
  })

  test("every contract is a valid EIP-55 address, and none is shared", () => {
    const addresses = Object.values(HYPEREVM).flatMap((evm) => [evm.coreDepositWallet, evm.cctpForwarder, evm.usdc])
    for (const address of addresses) expect(parseEvmAddress(address)).toBe(address)
    expect(new Set(addresses).size).toBe(addresses.length)
  })

  test("every endpoint is an https URL with no credentials, query or fragment, and Alchemy's networks are host labels", () => {
    for (const evm of Object.values(HYPEREVM)) {
      const url = new URL(evm.rpc)
      expect(url.protocol).toBe("https:")
      expect(url.username + url.password + url.search + url.hash).toBe("")
      expect(evm.alchemy).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/)
    }
  })

  test("the package's EVM endpoints are made for it as for a chain of the EVM table: public, or Alchemy when the key is set", () => {
    const { mainnet } = HYPEREVM
    expect(evmEndpoint(mainnet, {})).toEqual({ url: mainnet.rpc, headers: {}, provider: "public" })
    expect(evmEndpoint(mainnet, { ALCHEMY_API_KEY: "key" })).toEqual({
      url: "https://hyperliquid-mainnet.g.alchemy.com/v2",
      headers: { authorization: "Bearer key" },
      provider: "alchemy",
    })
  })
})

describe("hyperEvm", () => {
  test("gives the entry of a network's key", () => {
    expect(hyperEvm("testnet")).toBe(HYPEREVM.testnet)
  })

  test("refuses any other key as invalid_argument, listing the keys", () => {
    for (const key of ["", "devnet", "toString", "999"]) {
      try {
        hyperEvm(key)
        throw new Error("expected a refusal")
      } catch (error) {
        expect(isToolError(error) && error.code).toBe("invalid_argument")
        expect((error as Error).message).toContain("mainnet, testnet")
      }
    }
  })
})

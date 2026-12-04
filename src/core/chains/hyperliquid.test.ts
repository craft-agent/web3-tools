import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { HYPERLIQUID_NETWORKS, HYPERLIQUID_NETWORK_KEYS, hyperliquidNetwork } from "./hyperliquid"

describe("the Hyperliquid network table", () => {
  test("holds mainnet then testnet, named as messages name them", () => {
    expect(HYPERLIQUID_NETWORKS.map((network) => [network.key, network.name, network.testnet])).toEqual([
      ["mainnet", "Hyperliquid", false],
      ["testnet", "Hyperliquid testnet", true],
    ])
    expect(HYPERLIQUID_NETWORKS.map((network) => network.key)).toEqual([...HYPERLIQUID_NETWORK_KEYS])
  })

  test("every API base and explorer is an https URL with no path to /info, credentials, query or fragment", () => {
    for (const network of HYPERLIQUID_NETWORKS) {
      for (const text of [network.api, network.explorer]) {
        const url = new URL(text)
        expect(url.protocol).toBe("https:")
        expect(url.username + url.password + url.search + url.hash).toBe("")
      }
      expect(new URL(network.api).pathname).toBe("/")
    }
  })

  test("the two networks share no host", () => {
    const hosts = HYPERLIQUID_NETWORKS.flatMap((network) => [new URL(network.api).host, new URL(network.explorer).host])
    expect(new Set(hosts).size).toBe(hosts.length)
  })
})

describe("hyperliquidNetwork", () => {
  test("gives the network of a key", () => {
    expect(hyperliquidNetwork("testnet")).toMatchObject({ key: "testnet", testnet: true })
    expect(hyperliquidNetwork("mainnet").name).toBe("Hyperliquid")
  })

  test("refuses any other key as invalid_argument, listing the keys", () => {
    for (const key of ["", "devnet", "Mainnet", "toString"]) {
      try {
        hyperliquidNetwork(key)
        throw new Error("expected a refusal")
      } catch (error) {
        expect(isToolError(error) && error.code).toBe("invalid_argument")
        expect((error as Error).message).toContain("mainnet, testnet")
      }
    }
  })
})

import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { parseEvmAddress } from "../evm/address"
import {
  ENS_UNIVERSAL_RESOLVER_ADDRESS,
  EVM_CHAINS,
  EVM_CHAIN_KEYS,
  FEE_ORACLES,
  HYPERLIQUID_BRIDGE_ADDRESSES,
  MULTICALL3_ADDRESS,
  MULTICALL3_ZKSYNC_ADDRESS,
  PERMIT2_ADDRESS,
  ensChainOf,
  evmChain,
  type EvmChain,
} from "./evm"

const chains: readonly EvmChain[] = EVM_CHAINS

describe("the EVM chain table", () => {
  test("keys and chain ids are unique, and keys are lowercase words joined by -", () => {
    expect(new Set(chains.map((chain) => chain.key)).size).toBe(chains.length)
    expect(new Set(chains.map((chain) => chain.chainId)).size).toBe(chains.length)
    for (const chain of chains) {
      expect(chain.key).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
      expect(Number.isSafeInteger(chain.chainId) && chain.chainId > 0).toBe(true)
    }
  })

  test("every endpoint and explorer is an https origin or path with no credentials, query or fragment", () => {
    for (const chain of chains) {
      for (const text of [chain.rpc, chain.explorer]) {
        const url = new URL(text)
        expect(url.protocol).toBe("https:")
        expect(url.username + url.password + url.search + url.hash).toBe("")
      }
    }
  })

  test("Alchemy's network names are host labels", () => {
    for (const chain of chains) {
      if (chain.alchemy !== undefined) expect(chain.alchemy).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/)
    }
  })

  test("a testnet names a mainnet of the table, and a mainnet names none", () => {
    const mainnets = new Set(chains.filter((chain) => !chain.testnet).map((chain) => chain.key))
    for (const chain of chains) {
      if (chain.testnet) {
        expect(mainnets.has(chain.mainnet ?? "")).toBe(true)
      } else {
        expect(chain.mainnet).toBeUndefined()
      }
    }
  })

  test("every mainnet has one testnet", () => {
    for (const mainnet of chains.filter((chain) => !chain.testnet)) {
      expect(chains.filter((chain) => chain.mainnet === mainnet.key)).toHaveLength(1)
    }
  })

  test("Alchemy serves every chain but Scroll Sepolia", () => {
    expect(chains.filter((chain) => chain.alchemy === undefined).map((chain) => chain.key)).toEqual(["scroll-sepolia"])
  })

  test("a testnet has its mainnet's native coin and fee model", () => {
    for (const chain of chains) {
      if (!chain.testnet) continue
      const mainnet = evmChain(chain.mainnet ?? "")
      expect(chain.native).toEqual(mainnet.native)
      expect(chain.fee).toBe(mainnet.fee)
    }
  })

  test("the fee models are those the research settled", () => {
    const byModel = (model: string) =>
      chains.filter((chain) => !chain.testnet && chain.fee === model).map((chain) => chain.key)
    expect(byModel("op")).toEqual(["base", "optimism", "unichain", "celo", "world-chain", "ink", "zora"])
    expect(byModel("linea")).toEqual(["linea"])
    expect(byModel("mantle")).toEqual(["mantle"])
    expect(byModel("scroll")).toEqual(["scroll"])
  })

  test("only Celo's native coin answers as an ERC-20", () => {
    const withToken = chains.filter((chain) => chain.nativeToken !== undefined)
    expect(withToken.every((chain) => chain.key === "celo" || chain.mainnet === "celo")).toBe(true)
    expect(evmChain("celo").nativeToken).toBe("0x471EcE3750Da237f93B8E339c536989b8978a438")
  })

  test("every mainnet names CoinGecko's platform and native coin, as its /asset_platforms of 2026-11-29 gives them, and a testnet names none", () => {
    const named = Object.fromEntries(
      chains.filter((chain) => !chain.testnet).map((chain) => [chain.key, chain.coingecko] as const),
    )
    expect(named).toEqual({
      ethereum: { platform: "ethereum", coin: "ethereum" },
      base: { platform: "base", coin: "ethereum" },
      arbitrum: { platform: "arbitrum-one", coin: "ethereum" },
      optimism: { platform: "optimistic-ethereum", coin: "ethereum" },
      polygon: { platform: "polygon-pos", coin: "polygon-ecosystem-token" },
      bnb: { platform: "binance-smart-chain", coin: "binancecoin" },
      avalanche: { platform: "avalanche", coin: "avalanche-2" },
      linea: { platform: "linea", coin: "ethereum" },
      scroll: { platform: "scroll", coin: "ethereum" },
      zksync: { platform: "zksync", coin: "ethereum" },
      unichain: { platform: "unichain", coin: "ethereum" },
      gnosis: { platform: "xdai", coin: "xdai" },
      celo: { platform: "celo", coin: "celo" },
      mantle: { platform: "mantle", coin: "mantle" },
      sonic: { platform: "sonic", coin: "sonic-3" },
      "world-chain": { platform: "world-chain", coin: "ethereum" },
      ink: { platform: "ink", coin: "ethereum" },
      zora: { platform: "zora-network", coin: "ethereum" },
    })
    expect(chains.filter((chain) => chain.testnet && chain.coingecko !== undefined)).toEqual([])
  })

  test("Permit2 is the same valid address on every chain", () => {
    expect(parseEvmAddress(PERMIT2_ADDRESS)).toBe(PERMIT2_ADDRESS)
    expect(PERMIT2_ADDRESS).toBe("0x000000000022D473030F116dDEE9F6B43aC78BA3")
    expect(chains.every((chain) => chain.permit2 === PERMIT2_ADDRESS)).toBe(true)
  })

  test("the keys list the table in order", () => {
    expect(EVM_CHAIN_KEYS).toEqual(chains.map((chain) => chain.key) as typeof EVM_CHAIN_KEYS)
  })
})

describe("ensChainOf", () => {
  test("is Ethereum for a mainnet and Sepolia for a testnet, for every chain of the table", () => {
    for (const chain of chains) {
      expect(ensChainOf(chain).key).toBe(chain.testnet ? "sepolia" : "ethereum")
    }
  })
})

describe("the system addresses", () => {
  test("the Universal Resolver and Hyperliquid's bridges are valid EIP-55 addresses", () => {
    const addresses = [ENS_UNIVERSAL_RESOLVER_ADDRESS, ...HYPERLIQUID_BRIDGE_ADDRESSES.map((entry) => entry.address)]
    for (const address of addresses) {
      expect(parseEvmAddress(address)).toBe(address)
    }
  })

  test("the fee oracles are valid EIP-55 addresses, one per model that reads an L1 data fee", () => {
    expect(Object.keys(FEE_ORACLES).sort()).toEqual(["mantle", "op", "scroll"])
    for (const address of Object.values(FEE_ORACLES)) {
      expect(parseEvmAddress(address)).toBe(address)
    }
    expect(FEE_ORACLES.mantle).toBe(FEE_ORACLES.op)
  })

  test("Multicall3 sits at its usual address, at ZKsync's own, and is absent where it is not deployed", () => {
    for (const address of [MULTICALL3_ADDRESS, MULTICALL3_ZKSYNC_ADDRESS]) {
      expect(parseEvmAddress(address)).toBe(address)
    }
    const without = ["unichain-sepolia", "celo-sepolia", "sonic-testnet", "world-chain-sepolia"]
    expect(chains.filter((chain) => chain.multicall === undefined).map((chain) => chain.key)).toEqual(without)
    for (const key of ["zksync", "zksync-sepolia"]) expect(evmChain(key).multicall).toBe(MULTICALL3_ZKSYNC_ADDRESS)
    const others = chains.filter((chain) => chain.multicall !== undefined && !chain.key.startsWith("zksync"))
    expect(others.every((chain) => chain.multicall === MULTICALL3_ADDRESS)).toBe(true)
  })

  test("each bridge sits on a chain of the table, one mainnet and one testnet", () => {
    const bridged = HYPERLIQUID_BRIDGE_ADDRESSES.map((entry) => evmChain(entry.chain))
    expect(bridged.map((chain) => chain.testnet)).toEqual([false, true])
    expect(bridged[1].mainnet).toBe(bridged[0].key)
  })
})

describe("evmChain", () => {
  test("returns the entry for a key", () => {
    expect(evmChain("base").chainId).toBe(8453)
  })

  test("refuses an unknown key as invalid_argument, listing the keys", () => {
    try {
      evmChain("mainnet")
      throw new Error("expected a refusal")
    } catch (error) {
      expect(isToolError(error) && error.code).toBe("invalid_argument")
      expect((error as Error).message).toContain("ethereum, base")
    }
  })
})

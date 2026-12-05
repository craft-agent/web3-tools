import { ToolError } from "../errors"
import { evmChain, type EvmChain, type EvmChainKey } from "./evm"
import { hyperliquidNetwork, type HyperliquidNetworkKey } from "./hyperliquid"

/** One EVM chain of the table as Circle's CCTP V2 knows it: its domain and its native USDC. */
export type CctpChain = {
  /** The key of the chain in the EVM table. */
  readonly key: EvmChainKey
  /** Circle's CCTP domain of the chain. */
  readonly domain: number
  /** The chain's native USDC. */
  readonly usdc: string
}

/** A CCTP chain with the EVM chain it is a key of. */
export type CctpRoute = CctpChain & { readonly chain: EvmChain }

/**
 * Circle's TokenMessengerV2 of the networks, which sits at one address on every chain here: mainnet's chains pair with
 * Hyperliquid mainnet and testnet's with Hyperliquid testnet.
 */
export const CCTP_MESSENGER_V2: Readonly<Record<HyperliquidNetworkKey, string>> = {
  mainnet: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
  testnet: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
}

/**
 * Circle's Iris API of the networks, which quotes what a transfer costs. It is reached only through the package's HTTP
 * client as a service named `Circle`, and its address is never shown.
 */
export const CCTP_IRIS_API: Readonly<Record<HyperliquidNetworkKey, string>> = {
  mainnet: "https://iris-api.circle.com",
  testnet: "https://iris-api-sandbox.circle.com",
}

/** How a message names Circle's service. */
export const CIRCLE_SERVICE_NAME = "Circle"

/** The finality a deposit asks for: 1000, which Circle's fast transfer takes (2000 waits for finality). */
export const CCTP_FAST_FINALITY = 1000

/** The chains of the EVM table that CCTP V2 serves, mainnets first. */
export const CCTP_CHAINS: readonly CctpChain[] = [
  { key: "ethereum", domain: 0, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
  { key: "avalanche", domain: 1, usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E" },
  { key: "optimism", domain: 2, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
  { key: "arbitrum", domain: 3, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
  { key: "base", domain: 6, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  { key: "polygon", domain: 7, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
  { key: "sepolia", domain: 0, usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" },
  { key: "avalanche-fuji", domain: 1, usdc: "0x5425890298aed601595a70AB815c96711a31Bc65" },
  { key: "optimism-sepolia", domain: 2, usdc: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7" },
  { key: "arbitrum-sepolia", domain: 3, usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d" },
  { key: "base-sepolia", domain: 6, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
  { key: "polygon-amoy", domain: 7, usdc: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582" },
]

/** The CCTP chains that pair with the Hyperliquid network `network`: a mainnet chain with mainnet, a testnet chain with testnet. */
export function cctpRoutes(network: string): CctpRoute[] {
  const { testnet } = hyperliquidNetwork(network)
  return CCTP_CHAINS.map((entry) => ({ ...entry, chain: evmChain(entry.key) })).filter(
    (route) => route.chain.testnet === testnet,
  )
}

/**
 * The CCTP chain `key` names for the Hyperliquid network `network`. A chain the table does not hold, and one of the
 * other network's pairing (a testnet chain for mainnet), is `invalid_argument` and lists the chains that work.
 */
export function cctpRoute(network: string, key: string): CctpRoute {
  const routes = cctpRoutes(network)
  const found = routes.find((route) => route.key === key)
  if (found === undefined) {
    throw new ToolError(
      "invalid_argument",
      `The chain "${key}" is not one CCTP pairs with ${hyperliquidNetwork(network).name}; the chains are ${routes.map((route) => route.key).join(", ")}.`,
    )
  }
  return found
}

import { ToolError } from "../errors"

/** Every network key, in the table's order, for an argument's enum. */
export const HYPERLIQUID_NETWORK_KEYS = ["mainnet", "testnet"] as const

/** The key of a network in the table. */
export type HyperliquidNetworkKey = (typeof HYPERLIQUID_NETWORK_KEYS)[number]

/** One network of Hyperliquid's fixed table. */
export type HyperliquidNetwork = {
  /** The name a call gives the network by. */
  readonly key: HyperliquidNetworkKey
  /** How a message names the venue on this network; its endpoint is never shown. */
  readonly name: string
  /** The API's base URL, without the `/info` path. */
  readonly api: string
  readonly testnet: boolean
  /** The venue's block explorer. */
  readonly explorer: string
}

/** Every network the tools reach; a call names one by its key and never by a URL. */
export const HYPERLIQUID_NETWORKS: readonly HyperliquidNetwork[] = [
  {
    key: "mainnet",
    name: "Hyperliquid",
    api: "https://api.hyperliquid.xyz",
    testnet: false,
    explorer: "https://app.hyperliquid.xyz/explorer",
  },
  {
    key: "testnet",
    name: "Hyperliquid testnet",
    api: "https://api.hyperliquid-testnet.xyz",
    testnet: true,
    explorer: "https://app.hyperliquid-testnet.xyz/explorer",
  },
]

/** The network a key names; an unknown key is `invalid_argument` and lists the keys. */
export function hyperliquidNetwork(key: string): HyperliquidNetwork {
  const network = HYPERLIQUID_NETWORKS.find((entry) => entry.key === key)
  if (!network) {
    throw new ToolError(
      "invalid_argument",
      `No Hyperliquid network "${key}"; the networks are ${HYPERLIQUID_NETWORK_KEYS.join(", ")}.`,
    )
  }
  return network
}

import { ToolError } from "../errors"
import { HYPERLIQUID_NETWORK_KEYS, type HyperliquidNetworkKey } from "./hyperliquid"

/**
 * One of HyperEVM's two networks, the EVM chain that sits beside each Hyperliquid network. It is no chain a call can
 * name: it is read for a withdrawal's fee and for a deposit's contracts, and nothing is sent from it. It has the
 * fields the package's EVM client takes of a chain (`name`, `rpc`, `alchemy`), so that client is made for it as for
 * any chain of the EVM table.
 */
export type HyperEvm = {
  /** The Hyperliquid network it belongs to. */
  readonly key: HyperliquidNetworkKey
  readonly chainId: number
  /** How a message names it; its endpoint is never shown. */
  readonly name: string
  /** The public JSON-RPC endpoint, used when the Alchemy key is not set. */
  readonly rpc: string
  /** Alchemy's network name, as in `https://<network>.g.alchemy.com/v2`. */
  readonly alchemy: string
  /** Circle's CCTP domain of HyperEVM. */
  readonly cctpDomain: number
  /** The contract USDC is deposited to and whose `calculateCrossChainWithdrawalFee` prices a withdrawal. */
  readonly coreDepositWallet: string
  /** The contract that forwards a CCTP deposit to the venue. */
  readonly cctpForwarder: string
  /** Native USDC on HyperEVM. */
  readonly usdc: string
}

/** HyperEVM's CCTP domain, the same on both networks. */
const HYPEREVM_CCTP_DOMAIN = 19

/** HyperEVM of each Hyperliquid network, keyed by the network's key. */
export const HYPEREVM: Readonly<Record<HyperliquidNetworkKey, HyperEvm>> = {
  mainnet: {
    key: "mainnet",
    chainId: 999,
    name: "HyperEVM",
    rpc: "https://rpc.hyperliquid.xyz/evm",
    alchemy: "hyperliquid-mainnet",
    cctpDomain: HYPEREVM_CCTP_DOMAIN,
    coreDepositWallet: "0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24",
    cctpForwarder: "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757",
    usdc: "0xb88339CB7199b77E23DB6E890353E22632Ba630f",
  },
  testnet: {
    key: "testnet",
    chainId: 998,
    name: "HyperEVM Testnet",
    rpc: "https://rpc.hyperliquid-testnet.xyz/evm",
    alchemy: "hyperliquid-testnet",
    cctpDomain: HYPEREVM_CCTP_DOMAIN,
    coreDepositWallet: "0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206",
    cctpForwarder: "0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2",
    usdc: "0x2B3370eE501B4a559b57D449569354196457D8Ab",
  },
}

/** The HyperEVM of the Hyperliquid network `key` names; an unknown key is `invalid_argument` and lists the keys. */
export function hyperEvm(key: string): HyperEvm {
  const found = HYPERLIQUID_NETWORK_KEYS.find((entry) => entry === key)
  if (found === undefined) {
    throw new ToolError(
      "invalid_argument",
      `No HyperEVM for the Hyperliquid network "${key}"; the networks are ${HYPERLIQUID_NETWORK_KEYS.join(", ")}.`,
    )
  }
  return HYPEREVM[found]
}

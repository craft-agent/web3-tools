import { ToolError } from "../errors"

/**
 * What an EVM chain charges a transaction beyond `gasLimit × maxFeePerGas`, and so how a fee ceiling is checked:
 * `gas` nothing beyond gas; `linea` nothing beyond gas, but only `linea_estimateGas` prices the L1 data;
 * `op` the OP Stack `GasPriceOracle`'s L1 data fee and operator fee; `mantle` the same, with the L1 fee in MNT
 * through `tokenRatio()`; `scroll` the `L1GasPriceOracle`'s L1 data fee.
 */
export type FeeModel = "gas" | "linea" | "op" | "mantle" | "scroll"

/** A chain's native coin. */
export type NativeCoin = { readonly symbol: string; readonly decimals: number }

/** How CoinGecko names a chain: its asset platform, which prices tokens by contract, and the id of its native coin. */
export type CoinGeckoRef = { readonly platform: string; readonly coin: string }

/** One EVM chain of the fixed table. */
export type EvmChain = {
  /** The name a call gives the chain by. */
  readonly key: string
  readonly chainId: number
  readonly name: string
  readonly native: NativeCoin
  readonly testnet: boolean
  /** A testnet's mainnet, by key. */
  readonly mainnet?: string
  readonly explorer: string
  /** The public JSON-RPC endpoint, used when no provider serves the chain. */
  readonly rpc: string
  /** Alchemy's network name, as in `https://<network>.g.alchemy.com/v2`; absent where Alchemy does not serve it. */
  readonly alchemy?: string
  readonly fee: FeeModel
  /** Where the native coin also answers as an ERC-20, so a balance is never counted twice. */
  readonly nativeToken?: string
  /** Multicall3's address where it is deployed, which batches the reads of one block; absent where it is not. */
  readonly multicall?: string
  /** CoinGecko's platform and native coin id (from its `/asset_platforms`); absent on a testnet, whose tokens have no price. */
  readonly coingecko?: CoinGeckoRef
  /** Uniswap's Permit2, which sits at the same address on every chain; whether it holds code at a block is read, not assumed. */
  readonly permit2?: string
}

const ETH: NativeCoin = { symbol: "ETH", decimals: 18 }

/** Multicall3, at the same address on nearly every chain. */
export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11"

/** Multicall3 on ZKsync Era and its testnet, where the usual address cannot be deployed to. */
export const MULTICALL3_ZKSYNC_ADDRESS = "0xF9cda624FBC7e059355ce98a31693d299FACd963"

/** Uniswap's Permit2, deployed by CREATE2 at the same address on every chain of the table. */
export const PERMIT2_ADDRESS = "0x000000000022D473030F116dDEE9F6B43aC78BA3"

/**
 * The system address, from which a chain with EIP-7708 emits its own log of each native transfer, shaped as an
 * ERC-20 `Transfer`. It has no code and no key, so nothing but the chain emits from it, on any chain.
 */
export const NATIVE_TRANSFER_LOG_ADDRESS = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE"

/** Celo's native coin as an ERC-20 (`GoldToken`), at the same address on mainnet and Celo Sepolia. */
const CELO_AS_ERC20 = "0x471EcE3750Da237f93B8E339c536989b8978a438"

/** Every EVM chain the tools reach; a call names one by its key and never by a URL or a chain id. */
export const EVM_CHAINS = [
  {
    key: "ethereum",
    chainId: 1,
    name: "Ethereum",
    native: ETH,
    testnet: false,
    explorer: "https://etherscan.io",
    rpc: "https://ethereum-rpc.publicnode.com",
    alchemy: "eth-mainnet",
    coingecko: { platform: "ethereum", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "base",
    chainId: 8453,
    name: "Base",
    native: ETH,
    testnet: false,
    explorer: "https://basescan.org",
    rpc: "https://mainnet.base.org",
    alchemy: "base-mainnet",
    coingecko: { platform: "base", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "arbitrum",
    chainId: 42161,
    name: "Arbitrum One",
    native: ETH,
    testnet: false,
    explorer: "https://arbiscan.io",
    rpc: "https://arb1.arbitrum.io/rpc",
    alchemy: "arb-mainnet",
    coingecko: { platform: "arbitrum-one", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "optimism",
    chainId: 10,
    name: "OP Mainnet",
    native: ETH,
    testnet: false,
    explorer: "https://optimistic.etherscan.io",
    rpc: "https://mainnet.optimism.io",
    alchemy: "opt-mainnet",
    coingecko: { platform: "optimistic-ethereum", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "polygon",
    chainId: 137,
    name: "Polygon PoS",
    native: { symbol: "POL", decimals: 18 },
    testnet: false,
    explorer: "https://polygonscan.com",
    rpc: "https://polygon.drpc.org",
    alchemy: "polygon-mainnet",
    coingecko: { platform: "polygon-pos", coin: "polygon-ecosystem-token" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "bnb",
    chainId: 56,
    name: "BNB Smart Chain",
    native: { symbol: "BNB", decimals: 18 },
    testnet: false,
    explorer: "https://bscscan.com",
    rpc: "https://bsc-dataseed.bnbchain.org",
    alchemy: "bnb-mainnet",
    coingecko: { platform: "binance-smart-chain", coin: "binancecoin" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "avalanche",
    chainId: 43114,
    name: "Avalanche C-Chain",
    native: { symbol: "AVAX", decimals: 18 },
    testnet: false,
    explorer: "https://snowtrace.io",
    rpc: "https://api.avax.network/ext/bc/C/rpc",
    alchemy: "avax-mainnet",
    coingecko: { platform: "avalanche", coin: "avalanche-2" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "linea",
    chainId: 59144,
    name: "Linea",
    native: ETH,
    testnet: false,
    explorer: "https://lineascan.build",
    rpc: "https://rpc.linea.build",
    alchemy: "linea-mainnet",
    coingecko: { platform: "linea", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "linea",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "scroll",
    chainId: 534352,
    name: "Scroll",
    native: ETH,
    testnet: false,
    explorer: "https://scrollscan.com",
    rpc: "https://rpc.scroll.io",
    alchemy: "scroll-mainnet",
    coingecko: { platform: "scroll", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "scroll",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "zksync",
    chainId: 324,
    name: "ZKsync Era",
    native: ETH,
    testnet: false,
    explorer: "https://explorer.zksync.io",
    rpc: "https://mainnet.era.zksync.io",
    alchemy: "zksync-mainnet",
    coingecko: { platform: "zksync", coin: "ethereum" },
    multicall: MULTICALL3_ZKSYNC_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "unichain",
    chainId: 130,
    name: "Unichain",
    native: ETH,
    testnet: false,
    explorer: "https://uniscan.xyz",
    rpc: "https://mainnet.unichain.org",
    alchemy: "unichain-mainnet",
    coingecko: { platform: "unichain", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "gnosis",
    chainId: 100,
    name: "Gnosis",
    native: { symbol: "xDAI", decimals: 18 },
    testnet: false,
    explorer: "https://gnosisscan.io",
    rpc: "https://rpc.gnosischain.com",
    alchemy: "gnosis-mainnet",
    coingecko: { platform: "xdai", coin: "xdai" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "celo",
    chainId: 42220,
    name: "Celo",
    native: { symbol: "CELO", decimals: 18 },
    testnet: false,
    explorer: "https://celoscan.io",
    rpc: "https://forno.celo.org",
    alchemy: "celo-mainnet",
    coingecko: { platform: "celo", coin: "celo" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    nativeToken: CELO_AS_ERC20,
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "mantle",
    chainId: 5000,
    name: "Mantle",
    native: { symbol: "MNT", decimals: 18 },
    testnet: false,
    explorer: "https://mantlescan.xyz",
    rpc: "https://rpc.mantle.xyz",
    alchemy: "mantle-mainnet",
    coingecko: { platform: "mantle", coin: "mantle" },
    multicall: MULTICALL3_ADDRESS,
    fee: "mantle",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "sonic",
    chainId: 146,
    name: "Sonic",
    native: { symbol: "S", decimals: 18 },
    testnet: false,
    explorer: "https://sonicscan.org",
    rpc: "https://rpc.soniclabs.com",
    alchemy: "sonic-mainnet",
    coingecko: { platform: "sonic", coin: "sonic-3" },
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "world-chain",
    chainId: 480,
    name: "World Chain",
    native: ETH,
    testnet: false,
    explorer: "https://worldscan.org",
    rpc: "https://worldchain-mainnet.g.alchemy.com/public",
    alchemy: "worldchain-mainnet",
    coingecko: { platform: "world-chain", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "ink",
    chainId: 57073,
    name: "Ink",
    native: ETH,
    testnet: false,
    explorer: "https://explorer.inkonchain.com",
    rpc: "https://rpc-gel.inkonchain.com",
    alchemy: "ink-mainnet",
    coingecko: { platform: "ink", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "zora",
    chainId: 7777777,
    name: "Zora",
    native: ETH,
    testnet: false,
    explorer: "https://explorer.zora.energy",
    rpc: "https://rpc.zora.energy",
    alchemy: "zora-mainnet",
    coingecko: { platform: "zora-network", coin: "ethereum" },
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "sepolia",
    chainId: 11155111,
    name: "Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "ethereum",
    explorer: "https://sepolia.etherscan.io",
    rpc: "https://ethereum-sepolia-rpc.publicnode.com",
    alchemy: "eth-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "base-sepolia",
    chainId: 84532,
    name: "Base Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "base",
    explorer: "https://sepolia.basescan.org",
    rpc: "https://sepolia.base.org",
    alchemy: "base-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "arbitrum-sepolia",
    chainId: 421614,
    name: "Arbitrum Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "arbitrum",
    explorer: "https://sepolia.arbiscan.io",
    rpc: "https://sepolia-rollup.arbitrum.io/rpc",
    alchemy: "arb-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "optimism-sepolia",
    chainId: 11155420,
    name: "OP Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "optimism",
    explorer: "https://sepolia-optimism.etherscan.io",
    rpc: "https://sepolia.optimism.io",
    alchemy: "opt-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "polygon-amoy",
    chainId: 80002,
    name: "Polygon Amoy",
    native: { symbol: "POL", decimals: 18 },
    testnet: true,
    mainnet: "polygon",
    explorer: "https://amoy.polygonscan.com",
    rpc: "https://polygon-amoy.drpc.org",
    alchemy: "polygon-amoy",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "bnb-testnet",
    chainId: 97,
    name: "BNB Smart Chain Testnet",
    native: { symbol: "BNB", decimals: 18 },
    testnet: true,
    mainnet: "bnb",
    explorer: "https://testnet.bscscan.com",
    rpc: "https://bsc-testnet-dataseed.bnbchain.org",
    alchemy: "bnb-testnet",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "avalanche-fuji",
    chainId: 43113,
    name: "Avalanche Fuji",
    native: { symbol: "AVAX", decimals: 18 },
    testnet: true,
    mainnet: "avalanche",
    explorer: "https://testnet.snowtrace.io",
    rpc: "https://api.avax-test.network/ext/bc/C/rpc",
    alchemy: "avax-fuji",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "linea-sepolia",
    chainId: 59141,
    name: "Linea Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "linea",
    explorer: "https://sepolia.lineascan.build",
    rpc: "https://rpc.sepolia.linea.build",
    alchemy: "linea-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "linea",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "scroll-sepolia",
    chainId: 534351,
    name: "Scroll Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "scroll",
    explorer: "https://sepolia.scrollscan.com",
    rpc: "https://sepolia-rpc.scroll.io",
    multicall: MULTICALL3_ADDRESS,
    fee: "scroll",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "zksync-sepolia",
    chainId: 300,
    name: "ZKsync Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "zksync",
    explorer: "https://sepolia.explorer.zksync.io",
    rpc: "https://sepolia.era.zksync.dev",
    alchemy: "zksync-sepolia",
    multicall: MULTICALL3_ZKSYNC_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "unichain-sepolia",
    chainId: 1301,
    name: "Unichain Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "unichain",
    explorer: "https://sepolia.uniscan.xyz",
    rpc: "https://sepolia.unichain.org",
    alchemy: "unichain-sepolia",
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "gnosis-chiado",
    chainId: 10200,
    name: "Gnosis Chiado",
    native: { symbol: "xDAI", decimals: 18 },
    testnet: true,
    mainnet: "gnosis",
    explorer: "https://gnosis-chiado.blockscout.com",
    rpc: "https://rpc.chiadochain.net",
    alchemy: "gnosis-chiado",
    multicall: MULTICALL3_ADDRESS,
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "celo-sepolia",
    chainId: 11142220,
    name: "Celo Sepolia",
    native: { symbol: "CELO", decimals: 18 },
    testnet: true,
    mainnet: "celo",
    explorer: "https://sepolia.celoscan.io",
    rpc: "https://forno.celo-sepolia.celo-testnet.org",
    alchemy: "celo-sepolia",
    fee: "op",
    nativeToken: CELO_AS_ERC20,
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "mantle-sepolia",
    chainId: 5003,
    name: "Mantle Sepolia",
    native: { symbol: "MNT", decimals: 18 },
    testnet: true,
    mainnet: "mantle",
    explorer: "https://sepolia.mantlescan.xyz",
    rpc: "https://rpc.sepolia.mantle.xyz",
    alchemy: "mantle-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "mantle",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "sonic-testnet",
    chainId: 14601,
    name: "Sonic Testnet",
    native: { symbol: "S", decimals: 18 },
    testnet: true,
    mainnet: "sonic",
    explorer: "https://testnet.sonicscan.org",
    rpc: "https://rpc.testnet.soniclabs.com",
    alchemy: "sonic-testnet",
    fee: "gas",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "world-chain-sepolia",
    chainId: 4801,
    name: "World Chain Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "world-chain",
    explorer: "https://sepolia.worldscan.org",
    rpc: "https://worldchain-sepolia.g.alchemy.com/public",
    alchemy: "worldchain-sepolia",
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "ink-sepolia",
    chainId: 763373,
    name: "Ink Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "ink",
    explorer: "https://explorer-sepolia.inkonchain.com",
    rpc: "https://rpc-gel-sepolia.inkonchain.com",
    alchemy: "ink-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
  {
    key: "zora-sepolia",
    chainId: 999999999,
    name: "Zora Sepolia",
    native: ETH,
    testnet: true,
    mainnet: "zora",
    explorer: "https://sepolia.explorer.zora.energy",
    rpc: "https://sepolia.rpc.zora.energy",
    alchemy: "zora-sepolia",
    multicall: MULTICALL3_ADDRESS,
    fee: "op",
    permit2: PERMIT2_ADDRESS,
  },
] as const satisfies readonly EvmChain[]

/** The key of a chain in the table. */
export type EvmChainKey = (typeof EVM_CHAINS)[number]["key"]

/** Every key, in the table's order, for an argument's enum. */
export const EVM_CHAIN_KEYS = EVM_CHAINS.map((chain) => chain.key) as [EvmChainKey, ...EvmChainKey[]]

/** The chain a key names; an unknown key is `invalid_argument` and lists the keys. */
export function evmChain(key: string): EvmChain {
  const chain = EVM_CHAINS.find((entry) => entry.key === key)
  if (!chain) {
    throw new ToolError("invalid_argument", `No EVM chain "${key}"; the chains are ${EVM_CHAIN_KEYS.join(", ")}.`)
  }
  return chain
}

/** The OP Stack's `GasPriceOracle` predeploy, which Mantle's L2 shares. */
const OP_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F"

/** Scroll's `L1GasPriceOracle` predeploy. */
const SCROLL_L1_GAS_PRICE_ORACLE = "0x5300000000000000000000000000000000000002"

/** The contract each fee model's L1 data fee (and operator fee) is read from; `gas` and `linea` have none. */
export const FEE_ORACLES = {
  op: OP_GAS_PRICE_ORACLE,
  mantle: OP_GAS_PRICE_ORACLE,
  scroll: SCROLL_L1_GAS_PRICE_ORACLE,
} as const satisfies Partial<Record<FeeModel, string>>

/** ENS's Universal Resolver, at the same address on Ethereum and Sepolia; an upgradeable proxy. */
export const ENS_UNIVERSAL_RESOLVER_ADDRESS = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"

/** The chain ENS names resolve on for `chain`: Ethereum for a mainnet, Sepolia for a testnet. */
export function ensChainOf(chain: EvmChain): EvmChain {
  return evmChain(chain.testnet ? "sepolia" : "ethereum")
}

/**
 * Hyperliquid's deprecated deposit bridge (Bridge2), on Arbitrum and Arbitrum
 * Sepolia. Refused as a recipient on every chain: funds sent to it by anything
 * but its USDC are lost.
 */
export const HYPERLIQUID_BRIDGE_ADDRESSES: readonly { address: string; chain: EvmChainKey }[] = [
  { address: "0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7", chain: "arbitrum" },
  { address: "0x08cfc1B6b2dCF36A1480b99353A354AA8AC56f89", chain: "arbitrum-sepolia" },
]

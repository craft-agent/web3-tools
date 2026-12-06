import type { EvmChain } from "../chains/evm"
import type { SolanaChain } from "../chains/solana"

/** The environment a key is read from. */
export type Env = Readonly<Record<string, string | undefined>>

/** The variable holding the Alchemy key, which serves the EVM chains that have an Alchemy network. */
export const ALCHEMY_KEY_VARIABLE = "ALCHEMY_API_KEY"

/** The variable holding the Helius key, which serves Solana. */
export const HELIUS_KEY_VARIABLE = "HELIUS_API_KEY"

/** The variable holding the Etherscan key, which serves verified contract sources. */
export const ETHERSCAN_KEY_VARIABLE = "ETHERSCAN_API_KEY"

/** The variable holding the CoinGecko demo key, which serves prices. */
export const COINGECKO_KEY_VARIABLE = "COINGECKO_DEMO_API_KEY"

const MASKED_KEY_VARIABLES = [
  ALCHEMY_KEY_VARIABLE,
  HELIUS_KEY_VARIABLE,
  ETHERSCAN_KEY_VARIABLE,
  COINGECKO_KEY_VARIABLE,
] as const

/** What a client reaches an EVM chain by: the name its messages use, its public endpoint and its Alchemy network. A chain of the EVM table has these, and so does HyperEVM. */
export type EvmEndpointChain = Pick<EvmChain, "name" | "rpc" | "alchemy">

/** Who answers a call: a provider the key selects, or the chain table's public endpoint. */
export type Provider = "alchemy" | "helius" | "public"

/** Where a call goes: never shown, since a Helius URL carries its key. */
export type Endpoint = {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly provider: Provider
}

const PROVIDER_LABELS: Readonly<Record<Provider, string>> = {
  alchemy: "Alchemy",
  helius: "Helius",
  public: "public endpoint",
}

/**
 * What a provider's refusal says when it took the key and the key's app has the chain's network turned off. Only
 * Alchemy turns networks on and off for an app.
 */
const NETWORK_OFF_MESSAGES: Partial<Readonly<Record<Provider, RegExp>>> = {
  alchemy: /\bis not enabled for this app\b/i,
}

/** Whether `message`, a provider's own reason for refusing a call, says the key's app has the network turned off. */
export function saysNetworkOff(provider: Provider, message: string): boolean {
  return NETWORK_OFF_MESSAGES[provider]?.test(message) ?? false
}

/** The key of `variable` in `env`, trimmed; `undefined` when it is unset or blank. */
export function keyFrom(env: Env, variable: string): string | undefined {
  const key = env[variable]?.trim()
  return key ? key : undefined
}

/** The provider that serves an EVM chain under `env`, without building anything that carries a key. */
export function evmProvider(chain: EvmChain, env: Env = process.env): Provider {
  return chain.alchemy !== undefined && keyFrom(env, ALCHEMY_KEY_VARIABLE) !== undefined ? "alchemy" : "public"
}

/** The provider that serves a Solana cluster under `env`, without building anything that carries a key. */
export function solanaProvider(_chain: SolanaChain, env: Env = process.env): Provider {
  return keyFrom(env, HELIUS_KEY_VARIABLE) !== undefined ? "helius" : "public"
}

/** Where a call to an EVM chain goes: Alchemy with the key as a bearer token when it serves the chain, else the public endpoint. */
export function evmEndpoint(chain: Pick<EvmEndpointChain, "rpc" | "alchemy">, env: Env = process.env): Endpoint {
  const key = keyFrom(env, ALCHEMY_KEY_VARIABLE)
  if (key !== undefined && chain.alchemy !== undefined) {
    return {
      url: `https://${chain.alchemy}.g.alchemy.com/v2`,
      headers: { authorization: `Bearer ${key}` },
      provider: "alchemy",
    }
  }
  return { url: chain.rpc, headers: {}, provider: "public" }
}

/** Where a call to a Solana cluster goes: Helius with the key in the URL when it is set, else the public endpoint. */
export function solanaEndpoint(chain: SolanaChain, env: Env = process.env): Endpoint {
  const key = keyFrom(env, HELIUS_KEY_VARIABLE)
  if (key !== undefined) {
    return {
      url: `https://${chain.helius}.helius-rpc.com/?api-key=${encodeURIComponent(key)}`,
      headers: {},
      provider: "helius",
    }
  }
  return { url: chain.rpc, headers: {}, provider: "public" }
}

/** Every provider and service key that is set, as the value to mask from anything a client returns or throws. */
export function providerSecrets(env: Env = process.env): string[] {
  return MASKED_KEY_VARIABLES.flatMap((variable) => keyFrom(env, variable) ?? [])
}

/** How a provider is named in a message. */
export function providerLabel(provider: Provider): string {
  return PROVIDER_LABELS[provider]
}

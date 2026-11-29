import { ens_normalize } from "@adraffy/ens-normalize"
import { ENS_UNIVERSAL_RESOLVER_ADDRESS, ensChainOf, type EvmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type ClientOptions } from "../rpc/client"
import { bytesOfHex, bytesTail, decodeAbiString, word, WORD_BYTES } from "./abi"
import { parseEvmAddress } from "./address"
import { isOffchainLookup } from "./ens"
import { callParams, isRevert, LATEST_BLOCK } from "./reads"

/**
 * The first four bytes of the Keccak-256 of the Universal Resolver's `reverse(bytes,uint256)` and of the errors it
 * reverts with, as 8 hex digits. The signatures are those of ENS's documentation of the Universal Resolver
 * (https://docs.ens.domains/resolvers/universal/) and of its `IUniversalResolver` interface.
 */
export const ENS_REVERSE_SELECTORS = {
  /** `reverse(bytes lookupAddress, uint256 coinType)`, which returns `(string primary, address resolver, address reverseResolver)` */
  reverse: "5d78a217",
  /** `ResolverNotFound(bytes name)`: no resolver for the reverse name */
  resolverNotFound: "77209fe8",
  /** `ResolverNotContract(bytes name, address resolver)` */
  resolverNotContract: "1e9535f2",
  /** `UnsupportedResolverProfile(bytes4 selector)`: the resolver cannot answer `name()` or `addr()` */
  unsupportedResolverProfile: "7b1c461b",
  /** `ReverseAddressMismatch(string primary, bytes primaryAddress)`: the name does not resolve back to the address */
  reverseAddressMismatch: "ef9c03ce",
  /** `ResolverError(bytes errorData)`: a resolver reverted */
  resolverError: "95c0c752",
  /** `HttpError(uint16 status, string message)`: a gateway failed */
  httpError: "01800152",
} as const

/** The primary name of an address as far as it could be read. `null` with `read` is an answer: there is none. */
export type PrimaryName = {
  name: string | null
  /** `not_read` when the lookup could not be made; never an answer about the address. */
  status: "read" | "not_read"
  reason?: string
}

/** ENSIP-9's coin type of Ethereum's own addresses. */
const ETHEREUM_COIN_TYPE = 60n

/** ENSIP-19's coin type of an EVM chain is this flag with its chain id; the chain id must leave the flag alone. */
const CHAIN_COIN_TYPE_FLAG = 0x80000000n

/** The reverts that mean the address has no verified primary name, with what to say of each. */
const NO_NAME: Readonly<Record<string, string | undefined>> = {
  [ENS_REVERSE_SELECTORS.resolverNotFound]: undefined,
  [ENS_REVERSE_SELECTORS.resolverNotContract]: undefined,
  [ENS_REVERSE_SELECTORS.unsupportedResolverProfile]: undefined,
  [ENS_REVERSE_SELECTORS.reverseAddressMismatch]:
    "the name the address set does not resolve back to it, so ENS does not take it as its primary name",
}

const SELECTOR_DIGITS = 8

function notRead(reason: string): PrimaryName {
  return { name: null, status: "not_read", reason }
}

function coinTypeOf(chain: EvmChain, ensChain: EvmChain): bigint | undefined {
  if (chain.key === ensChain.key) return ETHEREUM_COIN_TYPE
  const id = BigInt(chain.chainId)
  return id < CHAIN_COIN_TYPE_FLAG ? CHAIN_COIN_TYPE_FLAG | id : undefined
}

function reverseCall(address: string, coinType: bigint): string {
  const head = `${word(BigInt(2 * WORD_BYTES))}${word(coinType)}`
  return `0x${ENS_REVERSE_SELECTORS.reverse}${head}${bytesTail(parseEvmAddress(address))}`
}

function isNormalized(name: string): boolean {
  try {
    return ens_normalize(name) === name
  } catch {
    return false
  }
}

/** The primary name of the answer `(string primary, address resolver, address reverseResolver)`. */
function nameOf(answer: unknown): PrimaryName {
  const bytes = bytesOfHex(answer)
  const name = bytes === undefined ? undefined : decodeAbiString(bytes)
  if (name === undefined) return notRead("the Universal Resolver answered something that is not a name")
  if (name === "") return { name: null, status: "read" }
  if (!isNormalized(name)) {
    return { name: null, status: "read", reason: "the name is not normalized (ENSIP-15), so it is not taken as a name" }
  }
  return { name, status: "read" }
}

/** What a failed call comes to: a revert says what it says, any other failure of the read is `not_read`. */
function failure(error: unknown): PrimaryName {
  if (!(error instanceof ToolError)) throw error
  if (!isRevert(error)) return notRead(error.message)
  if (isOffchainLookup(error.rpc)) {
    return notRead("the name needs an off-chain lookup, which these tools do not make")
  }
  const data = typeof error.rpc.data === "string" ? error.rpc.data.toLowerCase() : ""
  const selector = data.slice(2, 2 + SELECTOR_DIGITS)
  if (Object.hasOwn(NO_NAME, selector)) {
    const reason = NO_NAME[selector]
    return { name: null, status: "read", ...(reason === undefined ? {} : { reason }) }
  }
  return notRead(
    selector === ""
      ? "the Universal Resolver reverted without a reason"
      : `the Universal Resolver reverted (0x${selector})`,
  )
}

/**
 * The primary name of `address` for `chain`, from ENS's Universal Resolver `reverse(lookupAddress, coinType)` (which
 * returns `(string primary, address resolver, address reverseResolver)` and checks that the name resolves back to the
 * address; see https://docs.ens.domains/resolvers/universal/). The coin type is 60 on Ethereum and its testnet, and
 * ENSIP-19's `0x80000000 | chainId` on any other chain, whose own primary name it asks for. Names are read on the ENS
 * chain of `chain` (Ethereum for a mainnet, Sepolia for a testnet) at its latest block, never at the block of the
 * read the name accompanies. A name the resolver says is not the address's, or one that is not normalized (ENSIP-15),
 * is no name (`null`, `read`). An `OffchainLookup` is never followed, and any failure of the read is `not_read`: never
 * "no name".
 */
export async function primaryName(address: string, chain: EvmChain, options: ClientOptions): Promise<PrimaryName> {
  const ensChain = ensChainOf(chain)
  const coinType = coinTypeOf(chain, ensChain)
  if (coinType === undefined) return notRead(`ENS does not serve ${chain.name}`)
  const call = callParams({ to: ENS_UNIVERSAL_RESOLVER_ADDRESS, data: reverseCall(address, coinType) })
  try {
    return nameOf(await evmClient(ensChain, options).call("eth_call", [call, LATEST_BLOCK]))
  } catch (error) {
    return failure(error)
  }
}

import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex, readWord, WORD_BYTES } from "./abi"
import { canonicalSignature, itemSelector, itemTopic, parseSignature } from "./abi.signature"
import { lookupVerified } from "./abi.sources"
import type { Notice, SourceDeps, VerifiedLookup } from "./abi.sources.types"
import type { AbiItem } from "./abi.types"
import { atBlock, type PinnedBlock } from "./block"
import { parseEvmAddress } from "./address"
import { callView, codeAt, storageAt } from "./reads"

/** EIP-1967's implementation slot: `keccak256("eip1967.proxy.implementation") - 1`. */
export const EIP1967_IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"

/** EIP-1967's beacon slot: `keccak256("eip1967.proxy.beacon") - 1`. */
export const EIP1967_BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50"

/** EIP-1967's admin slot: `keccak256("eip1967.proxy.admin") - 1`. */
export const EIP1967_ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103"

/** OpenZeppelin's older (ZeppelinOS) implementation slot: `keccak256("org.zeppelinos.proxy.implementation")`. */
export const ZOS_IMPLEMENTATION_SLOT = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3"

/** OpenZeppelin's older (ZeppelinOS) admin slot: `keccak256("org.zeppelinos.proxy.admin")`. */
export const ZOS_ADMIN_SLOT = "0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b"

/** A minimal proxy (EIP-1167) is these bytes around its implementation's 20-byte address. */
const EIP1167 = {
  prefix: "363d3d373d3d3d363d73",
  suffix: "5af43d82803e903d91602b57fd5bf3",
}

/** The PUSH0 variant of the minimal proxy (ERC-7511). */
const EIP7511 = {
  prefix: "365f5f375f5f365f73",
  suffix: "5af43d5f5f3e5f3d91602a57fd5bf3",
}

/** An EIP-7702 delegated account's code: this prefix and the delegate's 20-byte address. */
const DELEGATION_PREFIX = "ef0100"

const ADDRESS_DIGITS = 40
const ADDRESS_BITS = 160n
const IMPLEMENTATION_CALL = itemSelector(parseSignature("implementation()"))

/** Which proxy pattern a contract follows. */
export type ProxyType = "eip1167" | "eip1967" | "eip1967_beacon" | "zos"

/** A proxy and where it forwards: `implementation` is `null` when it cannot be told (a beacon that does not answer). */
export type ProxyInfo = {
  type: ProxyType
  implementation: string | null
  beacon?: string
  /** `null` when the proxy has no admin slot set; absent for a minimal proxy, which has none. */
  admin?: string | null
}

/** What an address holds at a block. */
export type ProxyDetection = {
  kind: "account" | "delegated_account" | "contract"
  code_size: number
  /** The address an EIP-7702 account delegates to; it is not a proxy. */
  delegate_to?: string
  proxy: ProxyInfo | null
}

/** The address a storage word holds, checksummed; `null` for a word that is 0 or not an address. */
function addressOfWord(value: bigint): string | null {
  if (value === 0n || value >> ADDRESS_BITS !== 0n) return null
  return parseEvmAddress(`0x${value.toString(16).padStart(ADDRESS_DIGITS, "0")}`)
}

/** The address the EIP-7702 delegation `code` (as `0x` hex) names; `null` for any other code. */
export function delegateOfCode(code: string): string | null {
  const digits = code.slice(2)
  if (!digits.startsWith(DELEGATION_PREFIX) || digits.length !== DELEGATION_PREFIX.length + ADDRESS_DIGITS) return null
  return parseEvmAddress(`0x${digits.slice(DELEGATION_PREFIX.length)}`)
}

function minimalProxyTarget(digits: string): string | null {
  for (const { prefix, suffix } of [EIP1167, EIP7511]) {
    if (
      digits.length === prefix.length + ADDRESS_DIGITS + suffix.length &&
      digits.startsWith(prefix) &&
      digits.endsWith(suffix)
    ) {
      return parseEvmAddress(`0x${digits.slice(prefix.length, prefix.length + ADDRESS_DIGITS)}`)
    }
  }
  return null
}

async function beaconImplementation(client: JsonRpcClient, beacon: string, block: PinnedBlock): Promise<string | null> {
  const answer = await atBlock(client, block, () => callView(client, beacon, IMPLEMENTATION_CALL, block.tag))
  const bytes = answer.reverted ? undefined : bytesOfHex(answer.data)
  return bytes && bytes.length >= WORD_BYTES ? addressOfWord(readWord(bytes, 0)) : null
}

async function slotAddresses(client: JsonRpcClient, address: string, block: PinnedBlock) {
  const read = (slot: string) =>
    atBlock(client, block, () => storageAt(client, address, slot, block.tag)).then((word) =>
      addressOfWord(BigInt(word)),
    )
  const [implementation, beacon, admin, zosImplementation, zosAdmin] = await Promise.all([
    read(EIP1967_IMPLEMENTATION_SLOT),
    read(EIP1967_BEACON_SLOT),
    read(EIP1967_ADMIN_SLOT),
    read(ZOS_IMPLEMENTATION_SLOT),
    read(ZOS_ADMIN_SLOT),
  ])
  return { implementation, beacon, admin, zosImplementation, zosAdmin }
}

/**
 * What `address` is at `block`: no code (`account`), an EIP-7702 delegation (`delegated_account`, with its
 * `delegate_to`, which is not a proxy) or a `contract`, and for a contract the proxy pattern it follows, read at
 * that one block: an EIP-1167 or ERC-7511 minimal proxy by its code; else EIP-1967's implementation, then its beacon
 * (whose `implementation()` is called at the same block), then OpenZeppelin's older slots. The slots are read as
 * single `eth_getStorageAt` calls, since Multicall3 cannot read storage.
 */
export async function detectProxy(
  client: JsonRpcClient,
  _chain: EvmChain,
  address: string,
  block: PinnedBlock,
): Promise<ProxyDetection> {
  const code = await atBlock(client, block, () => codeAt(client, address, block.tag))
  const digits = code.slice(2)
  const codeSize = digits.length / 2
  if (codeSize === 0) return { kind: "account", code_size: 0, proxy: null }
  const delegate = delegateOfCode(code)
  if (delegate !== null) return { kind: "delegated_account", code_size: codeSize, delegate_to: delegate, proxy: null }
  const base = { kind: "contract" as const, code_size: codeSize }
  const minimal = minimalProxyTarget(digits)
  if (minimal !== null) return { ...base, proxy: { type: "eip1167", implementation: minimal } }
  const slots = await slotAddresses(client, address, block)
  if (slots.implementation !== null) {
    return { ...base, proxy: { type: "eip1967", implementation: slots.implementation, admin: slots.admin } }
  }
  if (slots.beacon !== null) {
    const implementation = await beaconImplementation(client, slots.beacon, block)
    return { ...base, proxy: { type: "eip1967_beacon", implementation, beacon: slots.beacon, admin: slots.admin } }
  }
  if (slots.zosImplementation !== null) {
    return { ...base, proxy: { type: "zos", implementation: slots.zosImplementation, admin: slots.zosAdmin } }
  }
  return { ...base, proxy: null }
}

/** Where an ABI item came from: the contract asked about, or the implementation it forwards to. */
export type AbiOrigin = "contract" | "implementation"

/** An item of a verified ABI with where it came from and, when the author wrote one, its NatSpec notice. */
export type MergedAbiItem = {
  item: AbiItem
  origin: AbiOrigin
  notice: Omit<Notice, "item"> | null
}

/** A contract's ABI as far as it could be read: the proxy it is, both lookups as they came out, and the merged ABI. */
export type ResolvedAbi = {
  proxy: ProxyDetection
  /** The implementation the slots, the code or the verifier named; `null` for a contract that is no proxy. */
  implementation_address: string | null
  contract: VerifiedLookup
  /** `null` when there is no implementation to ask about; it may be `not_read`, which is no negative answer. */
  implementation: VerifiedLookup | null
  /** The implementation's items first, then the contract's own, each selector or topic once. */
  abi: MergedAbiItem[]
}

function itemKey(item: AbiItem): string {
  return item.type === "event" ? `event:${itemTopic(item)}` : `${item.type}:${itemSelector(item)}`
}

function mergeItems(lookups: readonly { lookup: VerifiedLookup | null; origin: AbiOrigin }[]): MergedAbiItem[] {
  const merged = new Map<string, MergedAbiItem>()
  for (const { lookup, origin } of lookups) {
    if (lookup?.status !== "verified") continue
    const notices = new Map(lookup.notices.map(({ item, ...notice }) => [item, notice]))
    for (const item of lookup.abi) {
      const key = itemKey(item)
      if (!merged.has(key)) merged.set(key, { item, origin, notice: notices.get(canonicalSignature(item)) ?? null })
    }
  }
  return [...merged.values()]
}

/**
 * The ABI to decode data for `address` with, all as of `block`: what the address is and the proxy it follows
 * (`detectProxy`), the verified sources for the contract and, when the slots, the code or the verifier name an
 * implementation, for that too. The implementation's items come first, then the contract's own, so a proxy's
 * forwarded functions are named by the implementation; each selector or topic is kept once. A lookup that could
 * not be read stays `not_read` in `contract` or `implementation`; it is never turned into an empty ABI.
 */
export async function resolveContractAbi(
  chain: EvmChain,
  client: JsonRpcClient,
  address: string,
  block: PinnedBlock,
  deps: SourceDeps = {},
): Promise<ResolvedAbi> {
  const [proxy, contract] = await Promise.all([
    detectProxy(client, chain, address, block),
    lookupVerified(chain, address, deps),
  ])
  const verifierNamed = contract.status === "verified" ? contract.proxy?.implementations[0] : undefined
  const implementationAddress = proxy.proxy?.implementation ?? verifierNamed ?? null
  const implementation =
    implementationAddress !== null && implementationAddress !== parseEvmAddress(address)
      ? await lookupVerified(chain, implementationAddress, deps)
      : null
  return {
    proxy,
    implementation_address: implementationAddress,
    contract,
    implementation,
    abi: mergeItems([
      { lookup: implementation, origin: "implementation" },
      { lookup: contract, origin: "contract" },
    ]),
  }
}

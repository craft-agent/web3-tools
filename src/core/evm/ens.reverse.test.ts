import { describe, expect, test } from "bun:test"
import { ENS_UNIVERSAL_RESOLVER_ADDRESS, evmChain } from "../chains/evm"
import { ENS_REVERSE_SELECTORS, primaryName } from "./ens.reverse"
import { FakeEvmChain, selectorOf } from "./testing"
import { HARDHAT_ADDRESS_1 } from "./testing.sign"

const ADDRESS = HARDHAT_ADDRESS_1
/** ENSIP-19's coin type of an EVM chain: 0x80000000 with the chain id (a sum, since `|` works on 32-bit signed numbers). */
const coinTypeOf = (chainId: number) => 0x80000000 + chainId

function primary(fake: FakeEvmChain, chain = "ethereum", address = ADDRESS) {
  return primaryName(address, evmChain(chain), { fetch: fake.fetch, env: {} })
}

describe("the selectors of the reverse lookup", () => {
  test.each<[string, string]>([
    ["reverse(bytes,uint256)", ENS_REVERSE_SELECTORS.reverse],
    ["ResolverNotFound(bytes)", ENS_REVERSE_SELECTORS.resolverNotFound],
    ["ResolverNotContract(bytes,address)", ENS_REVERSE_SELECTORS.resolverNotContract],
    ["UnsupportedResolverProfile(bytes4)", ENS_REVERSE_SELECTORS.unsupportedResolverProfile],
    ["ReverseAddressMismatch(string,bytes)", ENS_REVERSE_SELECTORS.reverseAddressMismatch],
    ["ResolverError(bytes)", ENS_REVERSE_SELECTORS.resolverError],
    ["HttpError(uint16,string)", ENS_REVERSE_SELECTORS.httpError],
  ])("%s is the first four bytes of its Keccak-256", (signature, selector) => {
    expect(selector).toBe(selectorOf(signature))
  })
})

describe("the primary name", () => {
  test("on Ethereum: coin type 60, one call to the Universal Resolver at the latest block", async () => {
    const fake = new FakeEvmChain("ethereum").addPrimaryName(ADDRESS, 60, "raffy.eth")
    expect(await primary(fake)).toEqual({ name: "raffy.eth", status: "read" })
    expect(fake.requests).toHaveLength(1)
    const [request] = fake.requests
    expect(request).toMatchObject({ method: "eth_call", url: evmChain("ethereum").rpc })
    const [call, block] = request?.params as [{ to: string; data: string }, string]
    expect(call.to).toBe(ENS_UNIVERSAL_RESOLVER_ADDRESS)
    expect(call.data.startsWith(`0x${ENS_REVERSE_SELECTORS.reverse}`)).toBe(true)
    expect(call.data).toContain(ADDRESS.slice(2).toLowerCase())
    expect(block).toBe("latest")
  })

  test("on an L2: ENSIP-19's coin type, read on Ethereum", async () => {
    const fake = new FakeEvmChain("ethereum").addPrimaryName(ADDRESS, coinTypeOf(8453), "base.eth")
    expect(await primary(fake, "base")).toEqual({ name: "base.eth", status: "read" })
    expect(fake.requests[0]?.url).toBe(evmChain("ethereum").rpc)
    expect(await primary(fake, "optimism")).toEqual({ name: null, status: "read" })
  })

  test("on a testnet: Sepolia is read, coin type 60 for Sepolia itself and the flag with the chain id for an L2 testnet", async () => {
    const fake = new FakeEvmChain("sepolia")
      .addPrimaryName(ADDRESS, 60, "sep.eth")
      .addPrimaryName(ADDRESS, coinTypeOf(84532), "l2.eth")
    expect((await primary(fake, "sepolia")).name).toBe("sep.eth")
    expect((await primary(fake, "base-sepolia")).name).toBe("l2.eth")
    expect(new Set(fake.requests.map((request) => request.url))).toEqual(new Set([evmChain("sepolia").rpc]))
  })

  test("none is an answer: no reverse resolver, an empty record, and a name that does not resolve back", async () => {
    const fake = new FakeEvmChain("ethereum")
    expect(await primary(fake)).toEqual({ name: null, status: "read" })
    fake.addPrimaryName(ADDRESS, 60, "")
    expect(await primary(fake)).toEqual({ name: null, status: "read" })
    fake.addUnverifiedPrimaryName(ADDRESS, 60, "someone-else.eth")
    expect(await primary(fake)).toMatchObject({
      name: null,
      status: "read",
      reason: expect.stringContaining("resolve back"),
    })
  })

  test("a name that is not normalized is not taken as a name", async () => {
    const fake = new FakeEvmChain("ethereum").addPrimaryName(ADDRESS, 60, "Raffy.ETH")
    expect(await primary(fake)).toMatchObject({
      name: null,
      status: "read",
      reason: expect.stringContaining("normalized"),
    })
  })

  test("a name that needs an off-chain lookup is not_read, and nothing is fetched", async () => {
    const fake = new FakeEvmChain("ethereum").addOffchainPrimaryName(ADDRESS, 60)
    expect(await primary(fake)).toEqual({
      name: null,
      status: "not_read",
      reason: "the name needs an off-chain lookup, which these tools do not make",
    })
    expect(fake.requests).toHaveLength(1)
  })

  test("a chain whose id leaves no room for ENSIP-19's flag is one ENS does not serve, with no request", async () => {
    const fake = new FakeEvmChain("ethereum")
    const chain = { ...evmChain("base"), chainId: 2 ** 31 }
    expect(await primaryName(ADDRESS, chain, { fetch: fake.fetch, env: {} })).toEqual({
      name: null,
      status: "not_read",
      reason: "ENS does not serve Base",
    })
    expect(fake.requests).toHaveLength(0)
  })

  test("a node that fails, or a revert nothing explains, is not_read and never no name", async () => {
    const fake = new FakeEvmChain("ethereum")
    fake.inject("eth_call", { http: { status: 500, body: "Internal Server Error" } })
    expect(await primary(fake)).toMatchObject({ name: null, status: "not_read" })
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted", data: "0x12345678" } })
    expect(await primary(fake)).toEqual({
      name: null,
      status: "not_read",
      reason: "the Universal Resolver reverted (0x12345678)",
    })
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted" } })
    expect(await primary(fake)).toMatchObject({
      status: "not_read",
      reason: "the Universal Resolver reverted without a reason",
    })
  })

  test("a resolver that failed is not_read", async () => {
    const fake = new FakeEvmChain("ethereum")
    const data = `0x${ENS_REVERSE_SELECTORS.resolverError}`
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted", data } })
    expect(await primary(fake)).toMatchObject({ name: null, status: "not_read" })
  })
})

import { beforeEach, describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { ADMIN_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { lookupVerified, resetVerifiedCache } from "./abi.sources"
import { ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import { FakeServices } from "./testing.services"

const ethereum = evmChain("ethereum")
const ETHERSCAN_KEY_VALUE = "etherscan-test-key-98765"
const DEPLOYER = "0x36928500Bc1dCd7af6a2B4008875CC336b927D57"
const TX_HASH = `0x${"2f".repeat(32)}`

beforeEach(resetVerifiedCache)

function setup(env: Record<string, string> = {}) {
  const services = new FakeServices()
  const fetch = services.fetch(async () => {
    throw new Error("the chain is not asked")
  })
  return { services, deps: { fetch, env } }
}

describe("Sourcify", () => {
  test("a verified contract with its ABI, match, proxy, layout, notices and deployment", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: TOKEN_ABI,
      match: "exact_match",
      name: "TetherToken",
      compilerVersion: "0.4.18+commit.9cf6e910",
      proxy: { type: "EIP1967Proxy", implementations: [IMPLEMENTATION_ADDRESS.toLowerCase()] },
      storageLayout: { storage: [{ label: "owner", slot: "0" }] },
      userdoc: {
        methods: {
          "transfer(address,uint256)": { notice: "Moves tokens." },
          "nothing(uint8)": { notice: "Not in the ABI." },
          "freeze(address)": { notice: "x".repeat(3000) },
        },
        errors: { "Denied(address)": [{ notice: "Refused." }] },
      },
      devdoc: { events: { "Frozen(address)": { notice: "Said when frozen." } } },
      deployment: {
        deployer: DEPLOYER,
        transactionHash: TX_HASH.toUpperCase().replace("0X", "0x"),
        blockNumber: "4634748",
      },
    })

    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS.toLowerCase(), deps)

    expect(lookup).toMatchObject({
      status: "verified",
      source: "sourcify",
      name: "TetherToken",
      compiler: "0.4.18+commit.9cf6e910",
      match: "exact_match",
      proxy: { implementations: [IMPLEMENTATION_ADDRESS], type: "EIP1967Proxy" },
      storage_layout: { storage: [{ label: "owner", slot: "0" }] },
      deployment: { deployer: DEPLOYER, transaction: TX_HASH, block: "4634748" },
    })
    if (lookup.status !== "verified") throw new Error("not verified")
    expect(lookup.abi.map(({ type, name }) => `${type} ${name}`)).toEqual([
      "function transfer",
      "function freeze",
      "event Frozen",
      "error Denied",
    ])
    expect(lookup.notices).toEqual([
      { item: "transfer(address,uint256)", text: "Moves tokens." },
      { item: "freeze(address)", text: "x".repeat(1024), truncated_from: 3000 },
      { item: "Denied(address)", text: "Refused." },
      { item: "Frozen(address)", text: "Said when frozen." },
    ])
  })

  test("asks for the fields it reads at the chain id and the checksummed address, with no identity beyond accept", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    await lookupVerified(ethereum, TOKEN_ADDRESS.toLowerCase(), deps)
    const [request] = services.sourcify.requests
    expect(request?.path).toBe(`/server/v2/contract/1/${TOKEN_ADDRESS}`)
    expect(request?.query.fields).toBe("abi,compilation,proxyResolution,storageLayout,userdoc,devdoc,deployment")
    expect(Object.keys(request?.headers ?? {}).sort()).not.toContain("user-agent")
    expect(request?.headers.accept).toBe("application/json")
  })

  test("counts the malformed ABI items it left out, and says 0 when there are none", async () => {
    const { services, deps } = setup()
    const malformed = [
      5,
      { type: "function", name: "bad", inputs: [{ type: "uint7" }] },
      { type: "event", name: "Empty", inputs: [{ type: "tuple", components: [] }] },
      { type: "function" },
    ]
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_ABI, ...malformed] })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: TOKEN_ABI })
    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    expect(lookup).toMatchObject({ status: "verified", abi_items_dropped: 4 })
    if (lookup.status === "verified") expect(lookup.abi).toHaveLength(4)
    expect(await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).toMatchObject({ abi_items_dropped: 0 })
  })

  test("a match that is not exact", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI, match: "match" })
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({
      status: "verified",
      match: "match",
      proxy: null,
    })
  })

  test("a 404 with no Etherscan key is unverified, with Etherscan named as unchecked and never asked", async () => {
    const { services, deps } = setup()
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toEqual({
      status: "unverified",
      checked: ["sourcify"],
      unchecked: [{ source: "etherscan", reason: "no ETHERSCAN_API_KEY" }],
    })
    expect(services.etherscan.requests).toHaveLength(0)
  })

  test("a 429 is not_read, never unverified, and the rate limit is the reason", async () => {
    const { services, deps } = setup()
    services.sourcify.fail(1, TOKEN_ADDRESS, 429)
    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    expect(lookup).toMatchObject({ status: "not_read", failures: [{ source: "sourcify" }] })
    expect(JSON.stringify(lookup)).toContain("rate_limited")
  })

  test("a server error, a timeout and a chain Sourcify does not serve are not_read", async () => {
    const { services, deps } = setup()
    services.sourcify.fail(1, TOKEN_ADDRESS, 500).fail(1, IMPLEMENTATION_ADDRESS, 400)
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({ status: "not_read" })
    expect(await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).toMatchObject({ status: "not_read" })
    const slow = setup()
    slow.services.sourcify.fail(1, TOKEN_ADDRESS, "timeout")
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, { ...slow.deps, timeoutMs: 20 })).toMatchObject({
      status: "not_read",
      failures: [{ source: "sourcify", reason: expect.stringContaining("did not answer") }],
    })
  })

  test("an answer that is no contract is not_read", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    services.sourcify.fail(1, TOKEN_ADDRESS, 200)
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({ status: "not_read" })
  })
})

describe("the cache", () => {
  test("serves a second verified lookup without a request", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const first = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    const second = await lookupVerified(ethereum, TOKEN_ADDRESS.toLowerCase(), deps)
    expect(second).toBe(first)
    expect(services.sourcify.requests).toHaveLength(1)
  })

  test("keys by chain: the same address on another chain is asked again", async () => {
    const { services, deps } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    expect(await lookupVerified(evmChain("base"), TOKEN_ADDRESS, deps)).toMatchObject({ status: "unverified" })
    expect(services.sourcify.requests).toHaveLength(2)
  })

  test("never keeps an unverified or a not_read answer", async () => {
    const { services, deps } = setup()
    expect((await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).status).toBe("unverified")
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    expect((await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).status).toBe("verified")
    services.sourcify.fail(1, IMPLEMENTATION_ADDRESS, 500)
    expect((await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).status).toBe("not_read")
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: TOKEN_ABI })
    expect((await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).status).toBe("verified")
  })

  test("forgets the oldest of 200 entries", async () => {
    const { services, deps } = setup()
    const address = (index: number) => `0x${index.toString(16).padStart(40, "0")}`
    for (let index = 1; index <= 201; index++) services.sourcify.add(1, address(index), { abi: TOKEN_ABI })
    for (let index = 1; index <= 201; index++) await lookupVerified(ethereum, address(index), deps)
    expect(services.sourcify.requests).toHaveLength(201)
    await lookupVerified(ethereum, address(201), deps)
    expect(services.sourcify.requests).toHaveLength(201)
    await lookupVerified(ethereum, address(1), deps)
    expect(services.sourcify.requests).toHaveLength(202)
  })
})

describe("the key", () => {
  test("never appears in a result, even when Etherscan is asked", async () => {
    const { services, deps } = setup({ [ETHERSCAN_KEY_VARIABLE]: ETHERSCAN_KEY_VALUE })
    services.etherscan.accepts = ETHERSCAN_KEY_VALUE
    services.etherscan.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const results = [
      await lookupVerified(ethereum, TOKEN_ADDRESS, deps),
      await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps),
    ]
    services.etherscan.refusal = `Invalid API Key ${ETHERSCAN_KEY_VALUE}`
    results.push(await lookupVerified(ethereum, ADMIN_ADDRESS, deps))
    expect(results.map(({ status }) => status)).toEqual(["verified", "unverified", "not_read"])
    expect(JSON.stringify(results)).not.toContain(ETHERSCAN_KEY_VALUE)
    expect(services.etherscan.requests[0]?.query.apikey).toBe(ETHERSCAN_KEY_VALUE)
  })
})

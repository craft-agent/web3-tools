import { beforeEach, describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import { IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { lookupVerified, resetVerifiedCache } from "./abi.sources"
import { FakeServices } from "./testing.services"

const ethereum = evmChain("ethereum")
const KEY_VALUE = "etherscan-test-key-24680"

beforeEach(resetVerifiedCache)

function setup(env: Record<string, string> = { [ETHERSCAN_KEY_VARIABLE]: KEY_VALUE }) {
  const services = new FakeServices()
  const fetch = services.fetch(async () => {
    throw new Error("the chain is not asked")
  })
  return { services, deps: { fetch, env } }
}

describe("Etherscan, asked when Sourcify has not verified the contract and a key is set", () => {
  test("a verified contract, with the key as the apikey query parameter", async () => {
    const { services, deps } = setup()
    services.etherscan.add(1, TOKEN_ADDRESS, {
      abi: TOKEN_ABI,
      name: "TetherToken",
      compilerVersion: "v0.4.18+commit.9cf6e910",
      implementation: IMPLEMENTATION_ADDRESS.toLowerCase(),
    })

    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)

    expect(lookup).toMatchObject({
      status: "verified",
      source: "etherscan",
      name: "TetherToken",
      compiler: "v0.4.18+commit.9cf6e910",
      match: null,
      proxy: { implementations: [IMPLEMENTATION_ADDRESS], type: null },
      storage_layout: null,
      notices: [],
      deployment: null,
    })
    expect(services.sourcify.requests).toHaveLength(1)
    expect(services.etherscan.requests[0]?.path).toBe("/v2/api")
    expect(services.etherscan.requests[0]?.query).toEqual({
      chainid: "1",
      module: "contract",
      action: "getsourcecode",
      address: TOKEN_ADDRESS,
      apikey: KEY_VALUE,
    })
  })

  test("a contract Etherscan has not verified is unverified, with both sources checked", async () => {
    const { deps } = setup()
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toEqual({
      status: "unverified",
      checked: ["sourcify", "etherscan"],
      unchecked: [],
    })
  })

  test("an old-style answer that says it with status 0 is unverified too", async () => {
    const { services, deps } = setup()
    services.etherscan.refusal = "Contract source code not verified"
    expect((await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).status).toBe("unverified")
  })

  test("verifies a contract Sourcify failed on, and is not_read when it says unverified after that failure", async () => {
    const { services, deps } = setup()
    services.sourcify.fail(1, TOKEN_ADDRESS, 503).fail(1, IMPLEMENTATION_ADDRESS, 503)
    services.etherscan.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({
      status: "verified",
      source: "etherscan",
    })
    expect(await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).toMatchObject({
      status: "not_read",
      failures: [{ source: "sourcify" }],
    })
  })

  test("Sourcify's 404 and Etherscan's failure make not_read, never unverified", async () => {
    const { services, deps } = setup()
    services.etherscan.failure = 500
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({
      status: "not_read",
      failures: [{ source: "etherscan", reason: expect.stringContaining("HTTP 500") }],
    })
  })

  test("a rate limit answered with status 0 is a rate_limited failure", async () => {
    for (const text of ["Max rate limit reached", "Max calls per sec rate limit reached (5/sec)"]) {
      const { services, deps } = setup()
      services.etherscan.refusal = text
      expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toEqual({
        status: "not_read",
        failures: [{ source: "etherscan", reason: "rate_limited: Etherscan is rate limiting calls." }],
      })
    }
  })

  test("a refused key is an unauthenticated failure naming the variable, not the key", async () => {
    const { services, deps } = setup()
    services.etherscan.accepts = "another-credential"
    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    expect(lookup).toEqual({
      status: "not_read",
      failures: [{ source: "etherscan", reason: "unauthenticated: Etherscan refused the key in ETHERSCAN_API_KEY." }],
    })
    expect(JSON.stringify(lookup)).not.toContain(KEY_VALUE)
  })

  test("a chain the key does not cover is a failure saying so", async () => {
    const { services, deps } = setup()
    services.etherscan.refusal =
      "Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage."
    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, deps)
    expect(lookup).toMatchObject({ status: "not_read", failures: [{ source: "etherscan" }] })
    expect(JSON.stringify(lookup)).toContain("does not serve Ethereum")
    expect(JSON.stringify(lookup)).toContain("not supported for this chain")
  })

  test("any other refusal is a failure quoting it", async () => {
    const { services, deps } = setup()
    services.etherscan.refusal = "Query Timeout occured"
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({
      status: "not_read",
      failures: [{ reason: expect.stringContaining('"Query Timeout occured"') }],
    })
  })

  test("counts the malformed ABI items it left out", async () => {
    const { services, deps } = setup()
    services.etherscan.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_ABI, { type: "function", name: "bad", inputs: [{}] }] })
    services.etherscan.add(1, IMPLEMENTATION_ADDRESS, { abi: TOKEN_ABI })
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({
      source: "etherscan",
      abi_items_dropped: 1,
    })
    expect(await lookupVerified(ethereum, IMPLEMENTATION_ADDRESS, deps)).toMatchObject({ abi_items_dropped: 0 })
  })

  test("an ABI that is JSON but no list is a failure, not an empty ABI", async () => {
    const { services, deps } = setup()
    services.etherscan.add(1, TOKEN_ADDRESS, { abi: { not: "a list" } as unknown as unknown[] })
    expect(await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).toMatchObject({ status: "not_read" })
  })

  test("an ABI that is no JSON is a failure, not an empty ABI", async () => {
    const { deps } = setup()
    const lookup = await lookupVerified(ethereum, TOKEN_ADDRESS, {
      ...deps,
      fetch: async (url, init) =>
        url.includes("api.etherscan.io")
          ? Response.json({ status: "1", message: "OK", result: [{ ABI: "[not json" }] })
          : deps.fetch(url, init),
    })
    expect(lookup).toMatchObject({ status: "not_read", failures: [{ source: "etherscan" }] })
  })

  test("is never asked without a key", async () => {
    const { services, deps } = setup({})
    services.etherscan.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    expect((await lookupVerified(ethereum, TOKEN_ADDRESS, deps)).status).toBe("unverified")
    expect(services.etherscan.requests).toHaveLength(0)
  })
})

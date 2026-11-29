import { beforeEach, describe, expect, test } from "bun:test"
import { evmChain } from "../chains/evm"
import { ADMIN_ADDRESS, IMPLEMENTATION_ABI, IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { canonicalSignature } from "./abi.signature"
import { resolveBlock } from "./block"
import { EIP1967_IMPLEMENTATION_SLOT, resolveContractAbi } from "./proxy"
import { FakeEvmChain } from "./testing"
import { FakeServices } from "./testing.services"

const ethereum = evmChain("ethereum")

beforeEach(resetVerifiedCache)

function setup() {
  const fake = new FakeEvmChain("ethereum")
  const services = new FakeServices()
  const deps = { fetch: services.fetch(fake.fetch), env: {} }
  const resolve = async (address: string) => {
    const client = fake.client()
    const block = await resolveBlock(client, "latest")
    fake.requests.length = 0
    return resolveContractAbi(ethereum, client, address, block, deps)
  }
  return { fake, services, resolve }
}

const names = (resolved: Awaited<ReturnType<typeof resolveContractAbi>>) =>
  resolved.abi.map(({ item, origin }) => `${origin}:${canonicalSignature(item)}`)

describe("resolveContractAbi", () => {
  test("a verified contract that is no proxy: its own items, with their notices", async () => {
    const { fake, services, resolve } = setup()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: TOKEN_ABI,
      userdoc: { methods: { "transfer(address,uint256)": { notice: "Moves tokens." } } },
    })
    const resolved = await resolve(TOKEN_ADDRESS)
    expect(resolved.proxy).toEqual({ kind: "contract", code_size: 5, proxy: null })
    expect(resolved.implementation).toBeNull()
    expect(resolved.implementation_address).toBeNull()
    expect(resolved.contract.status).toBe("verified")
    expect(names(resolved)).toEqual([
      "contract:transfer(address,uint256)",
      "contract:freeze(address)",
      "contract:Frozen(address)",
      "contract:Denied(address)",
    ])
    expect(resolved.abi[0]?.notice).toEqual({ text: "Moves tokens." })
    expect(resolved.abi[1]?.notice).toBeNull()
  })

  test("a proxy: the implementation's items first, the proxy's own after, each selector once", async () => {
    const { fake, services, resolve } = setup()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: IMPLEMENTATION_ABI })

    const resolved = await resolve(TOKEN_ADDRESS)

    expect(resolved.implementation_address).toBe(IMPLEMENTATION_ADDRESS)
    expect(resolved.implementation?.status).toBe("verified")
    expect(names(resolved)).toEqual([
      "implementation:upgradeNote(string)",
      "implementation:transfer(address,uint256)",
      "contract:freeze(address)",
      "contract:Frozen(address)",
      "contract:Denied(address)",
    ])
    expect(resolved.abi[1]?.item.inputs.map(({ name }) => name)).toEqual(["recipient", "amount"])
  })

  test("a proxy only the verifier knows: Sourcify's proxy resolution names the implementation", async () => {
    const { fake, services, resolve } = setup()
    fake.addContract(TOKEN_ADDRESS).addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: TOKEN_ABI,
      proxy: { type: "GnosisSafeProxy", implementations: [IMPLEMENTATION_ADDRESS] },
    })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: IMPLEMENTATION_ABI })
    const resolved = await resolve(TOKEN_ADDRESS)
    expect(resolved.proxy.proxy).toBeNull()
    expect(resolved.implementation_address).toBe(IMPLEMENTATION_ADDRESS)
    expect(names(resolved)[0]).toBe("implementation:upgradeNote(string)")
  })

  test("an implementation that could not be read stays not_read and is no empty ABI", async () => {
    const { fake, services, resolve } = setup()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    services.sourcify.fail(1, IMPLEMENTATION_ADDRESS, 429)
    const resolved = await resolve(TOKEN_ADDRESS)
    expect(resolved.implementation).toMatchObject({ status: "not_read", failures: [{ source: "sourcify" }] })
    expect(names(resolved)).toHaveLength(4)
  })

  test("an unverified contract has no items, and says it is unverified", async () => {
    const { fake, resolve } = setup()
    fake.addContract(TOKEN_ADDRESS)
    const resolved = await resolve(TOKEN_ADDRESS)
    expect(resolved.contract.status).toBe("unverified")
    expect(resolved.abi).toEqual([])
  })

  test("a proxy that names itself is asked about once", async () => {
    const { fake, services, resolve } = setup()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: TOKEN_ABI,
      proxy: { type: "EIP1967Proxy", implementations: [TOKEN_ADDRESS] },
    })
    const resolved = await resolve(TOKEN_ADDRESS)
    expect(resolved.implementation).toBeNull()
    expect(services.sourcify.requests).toHaveLength(1)
  })

  test("reads the chain at the one block, and an address without code has no lookups' items", async () => {
    const { fake, services, resolve } = setup()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    await resolve(TOKEN_ADDRESS)
    expect(new Set(fake.stateBlocks()).size).toBe(1)
    expect((await resolve(ADMIN_ADDRESS)).proxy.kind).toBe("account")
  })
})

import { describe, expect, test } from "bun:test"
import { ENS_UNIVERSAL_RESOLVER_ADDRESS, evmChain } from "../chains/evm"
import { setupRead } from "./read.fixtures"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

function setup(chain = "ethereum") {
  const rig = setupRead(chain)
  return {
    ...rig,
    read: async (args: Record<string, unknown>) => (await rig.call({ method: "address", ...args })).address!,
  }
}

describe("address: ENS", () => {
  test("a name given as the address is resolved forward and both are shown", async () => {
    const { fake, read } = setup()
    fake.addEnsName("raffy.eth", HARDHAT_ADDRESS_1.toLowerCase())
    expect(await read({ address: "RaFFy.ETH" })).toMatchObject({
      address: HARDHAT_ADDRESS_1,
      ens: { chain: "ethereum", resolved_from: "raffy.eth" },
    })
  })

  test("a name that resolves off-chain, or to nothing, is refused as for a send", async () => {
    const { fake, read } = setup()
    fake.addOffchainEnsName("far.eth")
    await expect(read({ address: "far.eth" })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(read({ address: "nobody.eth" })).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("the primary name is read on the ENS chain, at its latest block, whatever block was asked", async () => {
    const { fake, read } = setup("base")
    fake.addPrimaryName(HARDHAT_ADDRESS_0, 0x80000000 + 8453, "me.base.eth")

    const result = await read({ address: HARDHAT_ADDRESS_0, block: 90 })

    expect(result.ens).toEqual({
      chain: "ethereum",
      resolved_from: null,
      primary: { name: "me.base.eth", status: "read" },
    })
    expect(result.block.number).toBe("90")
    const latest = fake.requestsOf("eth_call").filter(([, block]) => block === "latest")
    expect(latest).toHaveLength(1)
    expect((latest[0]?.[0] as { to: string }).to).toBe(ENS_UNIVERSAL_RESOLVER_ADDRESS)
    expect(fake.requests.filter((request) => request.url === evmChain("ethereum").rpc)).toHaveLength(1)
  })

  test("a testnet reads Sepolia's ENS", async () => {
    const { fake, read } = setup("base-sepolia")
    const result = await read({ address: HARDHAT_ADDRESS_0 })
    expect(result.ens.chain).toBe("sepolia")
    expect(
      new Set(fake.requests.filter((request) => request.method === "eth_call").map((request) => request.url)),
    ).toEqual(new Set([evmChain("sepolia").rpc]))
  })

  test("a name that needs an off-chain lookup, or a failed read, is not_read and never no name", async () => {
    const { fake, read } = setup()
    fake.addOffchainPrimaryName(HARDHAT_ADDRESS_0, 60)
    expect((await read({ address: HARDHAT_ADDRESS_0 })).ens.primary).toEqual({
      name: null,
      status: "not_read",
      reason: "the name needs an off-chain lookup, which these tools do not make",
    })
    fake.inject("eth_call", { http: { status: 500, body: "Internal Server Error" } })
    expect((await read({ address: HARDHAT_ADDRESS_1 })).ens.primary).toMatchObject({ name: null, status: "not_read" })
  })

  test("an address with no primary name has none, as an answer", async () => {
    const { read } = setup()
    expect((await read({ address: HARDHAT_ADDRESS_0 })).ens.primary).toEqual({ name: null, status: "read" })
  })
})

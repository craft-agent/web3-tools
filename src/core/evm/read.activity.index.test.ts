import { describe, expect, test } from "bun:test"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { TOKEN_ADDRESS, ADMIN_ADDRESS } from "./abi.fixtures"
import { INDEXED_ENV, OWNER } from "./read.portfolio.fixtures"
import { setupRead } from "./read.fixtures"
import { nodeError } from "./testing.answers"
import type { FakeAlchemyTransfer } from "./testing"

const NFT = "0x1111111111111111111111111111111111111111"
const SPAMMER = "0x6666666666666666666666666666666666666666"
const hash = (digit: string) => `0x${digit.repeat(64)}`
const TIME = "2024-01-01T00:00:00.000Z"

function setup(chain = "ethereum") {
  const rig = setupRead(chain, INDEXED_ENV)
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "activity", address: OWNER, ...args })).activity!,
  }
}

const transfers: FakeAlchemyTransfer[] = [
  { block: 90n, hash: hash("1"), from: OWNER, to: ADMIN_ADDRESS, category: "external", value: 10n ** 18n, time: TIME },
  {
    block: 95n,
    hash: hash("2"),
    from: ADMIN_ADDRESS,
    to: OWNER,
    category: "erc20",
    value: 5_000_000n,
    decimals: 6,
    asset: "USDC",
    contract: TOKEN_ADDRESS,
  },
  {
    block: 96n,
    hash: hash("3"),
    from: SPAMMER,
    to: OWNER,
    category: "erc20",
    value: 0n,
    decimals: 6,
    asset: "USDC",
    contract: TOKEN_ADDRESS,
  },
  { block: 85n, hash: hash("4"), from: ADMIN_ADDRESS, to: OWNER, category: "internal", value: 2n * 10n ** 18n },
  { block: 80n, hash: hash("5"), from: OWNER, to: OWNER, category: "external", value: 1n },
  {
    block: 70n,
    hash: hash("6"),
    from: ADMIN_ADDRESS,
    to: OWNER,
    category: "erc721",
    asset: "NFT",
    contract: NFT,
    tokenId: 7n,
  },
  {
    block: 60n,
    hash: hash("7"),
    from: ADMIN_ADDRESS,
    to: OWNER,
    category: "erc1155",
    asset: null,
    contract: NFT,
    entries: [
      [1n, 3n],
      [2n, 4n],
    ],
  },
]

function fill(fake: { alchemy: { addTransfer(t: FakeAlchemyTransfer): unknown } }) {
  for (const transfer of transfers) fake.alchemy.addTransfer(transfer)
}

describe("activity: from Alchemy's index", () => {
  test("sent and received transfers merged newest first, with their time, direction, asset and amount", async () => {
    const { fake, read } = setup()
    fill(fake)

    const result = await read()

    expect(result).toMatchObject({
      chain: "ethereum",
      address: OWNER,
      ens: null,
      source: "alchemy_index",
      coverage: null,
      next_cursor: null,
      items_omitted: 0,
      zero_value_dropped: 1,
      not_read: [],
    })
    expect(result.items.map((item) => [item.block, item.category, item.direction])).toEqual([
      ["95", "erc20", "in"],
      ["90", "external", "out"],
      ["85", "internal", "in"],
      ["80", "external", "self"],
      ["70", "erc721", "in"],
      ["60", "erc1155", "in"],
      ["60", "erc1155", "in"],
    ])
    expect(result.items[0]).toEqual({
      hash: hash("2"),
      block: "95",
      time: null,
      category: "erc20",
      direction: "in",
      from: ADMIN_ADDRESS,
      to: OWNER,
      asset: { address: TOKEN_ADDRESS, symbol: "USDC" },
      amount: { raw: "5000000", decimals: 6, formatted: "5" },
      token_id: null,
    })
    expect(result.items[1]).toMatchObject({
      time: "2024-01-01T00:00:00Z",
      asset: { address: null, symbol: "ETH" },
      amount: { raw: String(10n ** 18n), decimals: 18, formatted: "1" },
    })
    expect(result.items[4]).toMatchObject({ amount: null, token_id: "7", asset: { address: NFT, symbol: "NFT" } })
    expect(result.items.slice(5).map((item) => [item.token_id, item.amount])).toEqual([
      ["1", { raw: "3", decimals: null, formatted: null }],
      ["2", { raw: "4", decimals: null, formatted: null }],
    ])
  })

  test("both directions are asked, newest first, with every category the chain serves and zero values kept", async () => {
    const { fake, read } = setup()
    fill(fake)
    await read()

    const asked = fake.requestsOf("alchemy_getAssetTransfers").map(([params]) => params)
    expect(asked).toEqual([
      {
        fromBlock: "0x0",
        fromAddress: OWNER,
        category: ["external", "internal", "erc20", "erc721", "erc1155"],
        order: "desc",
        excludeZeroValue: false,
        maxCount: "0x64",
        withMetadata: true,
      },
      {
        fromBlock: "0x0",
        toAddress: OWNER,
        category: ["external", "internal", "erc20", "erc721", "erc1155"],
        order: "desc",
        excludeZeroValue: false,
        maxCount: "0x64",
        withMetadata: true,
      },
    ])
  })

  test("a cursor resumes each direction exactly where the last page stopped: every transfer once, none lost", async () => {
    for (const pageSize of [undefined, 3, 1]) {
      const { fake, read } = setup()
      fill(fake)
      fake.alchemy.transferPageSize = pageSize
      const seen: string[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const page = await read({ limit: 2, ...(cursor === null ? {} : { cursor }) })
        seen.push(...page.items.map((item) => `${item.block}:${item.token_id ?? ""}`))
        cursor = page.next_cursor
        pages += 1
        expect(page.items.length).toBeLessThanOrEqual(2)
      } while (cursor !== null && pages < 20)

      expect(seen).toEqual(["95:", "90:", "85:", "80:", "70:7", "60:1", "60:2"])
    }
  })

  test("a page counts the poisoning it passed over, and no more than its limit of items is listed", async () => {
    const { fake, read } = setup()
    fill(fake)

    const first = await read({ limit: 1 })
    expect(first.items.map((item) => item.block)).toEqual(["95"])
    expect(first.zero_value_dropped).toBe(1)
    expect(first.next_cursor).not.toBeNull()

    const second = await read({ limit: 1, cursor: first.next_cursor! })
    expect(second.items.map((item) => item.block)).toEqual(["90"])
    expect(second.zero_value_dropped).toBe(0)
  })

  test("a zero native transfer from another is not poisoning, and a zero token transfer from the address itself is not either", async () => {
    const { fake, read } = setup()
    fake.alchemy.addTransfer({ block: 5n, hash: hash("a"), from: SPAMMER, to: OWNER, category: "external", value: 0n })
    fake.alchemy.addTransfer({
      block: 6n,
      hash: hash("b"),
      from: OWNER,
      to: SPAMMER,
      category: "erc20",
      value: 0n,
      decimals: 6,
      contract: TOKEN_ADDRESS,
    })

    const result = await read()

    expect(result.items.map((item) => item.block)).toEqual(["6", "5"])
    expect(result.zero_value_dropped).toBe(0)
  })

  test("an erc20 row of the system address, a chain's own log of a native transfer, is neither listed nor counted as poisoning", async () => {
    const { fake, read } = setup()
    const own = { from: OWNER, to: ADMIN_ADDRESS, value: 10n ** 18n }
    fake.alchemy.addTransfer({ block: 9n, hash: hash("a"), category: "external", ...own })
    fake.alchemy.addTransfer({
      block: 9n,
      hash: hash("a"),
      category: "erc20",
      ...own,
      contract: NATIVE_TRANSFER_LOG_ADDRESS.toLowerCase(),
    })
    fake.alchemy.addTransfer({
      block: 8n,
      hash: hash("b"),
      from: SPAMMER,
      to: OWNER,
      category: "erc20",
      value: 0n,
      contract: NATIVE_TRANSFER_LOG_ADDRESS.toLowerCase(),
    })
    fake.alchemy.addTransfer({
      block: 7n,
      hash: hash("c"),
      from: ADMIN_ADDRESS,
      to: OWNER,
      category: "erc20",
      value: 5_000_000n,
      decimals: 6,
      asset: "USDC",
      contract: TOKEN_ADDRESS,
    })

    const result = await read()

    expect(result.items.map((item) => [item.block, item.category, item.asset.address])).toEqual([
      ["9", "external", null],
      ["7", "erc20", TOKEN_ADDRESS],
    ])
    expect(result.zero_value_dropped).toBe(0)
  })

  test("internal transfers are asked for only where Alchemy serves them, and the chain's gap is named", async () => {
    const asked = async (chain: string) => {
      const { fake, read } = setup(chain)
      const result = await read()
      const [params] = fake.requestsOf("alchemy_getAssetTransfers")[0] as [
        { category: string[]; withMetadata?: boolean },
      ]
      return { categories: params.category, metadata: params.withMetadata, not_read: result.not_read }
    }

    for (const chain of ["ethereum", "polygon", "base", "bnb", "avalanche"]) {
      expect((await asked(chain)).categories).toContain("internal")
    }
    expect(await asked("arbitrum")).toEqual({
      categories: ["external", "erc20", "erc721", "erc1155"],
      metadata: true,
      not_read: ["internal_transfers"],
    })
    expect(await asked("linea")).toEqual({
      categories: ["external", "erc20", "erc721", "erc1155"],
      metadata: undefined,
      not_read: ["internal_transfers", "block_times"],
    })
  })

  test("a direction that failed adds nothing and is named; its place in the cursor does not move", async () => {
    const { fake, read } = setup()
    fill(fake)
    fake.alchemy.failures.set("alchemy_getAssetTransfers", { after: 1, answer: nodeError("busy") })

    const first = await read({ limit: 2 })

    expect(first.items.map((item) => item.block)).toEqual(["90", "80"])
    expect(first.not_read).toEqual([expect.stringContaining("received transfers: upstream_error")])
    expect(first.next_cursor).not.toBeNull()

    fake.alchemy.failures.clear()
    const second = await read({ limit: 20, cursor: first.next_cursor! })
    expect(second.items.map((item) => item.block)).toEqual(["95", "85", "70", "60", "60"])
  })

  test("both directions failing is a failed call, never an empty history", async () => {
    const { fake, read } = setup()
    fake.alchemy.failures.set("alchemy_getAssetTransfers", { after: 0, answer: nodeError("down") })
    await expect(read()).rejects.toMatchObject({ code: "upstream_error" })
  })
})

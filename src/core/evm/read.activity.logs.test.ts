import { describe, expect, test } from "bun:test"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { ADMIN_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { decodeCursor, encodeCursor } from "./read.activity.cursor"
import {
  erc721TransferLog,
  nativeTransferLog,
  setupRead,
  TOPICS,
  transferBatchLog,
  transferLog,
  transferSingleLog,
} from "./read.fixtures"
import { INDEXED_ENV, OWNER } from "./read.portfolio.fixtures"

const NFT = "0x1111111111111111111111111111111111111111"
const SEMI = "0x2222222222222222222222222222222222222222"
const SPAMMER = "0x6666666666666666666666666666666666666666"

function setup(chain = "ethereum", env: Record<string, string> = {}) {
  const rig = setupRead(chain, env)
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "activity", address: OWNER, ...args })).activity!,
  }
}

describe("activity: from the Transfer logs", () => {
  test("token transfers of every standard, in and out, newest first, with the symbols and decimals the tokens declare", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { symbol: "USDT", decimals: 6 })
    fake.addErc721(NFT, { symbol: "NFT" })
    fake.addErc1155(SEMI)
    fake.addLog(90, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 2_500_000n))
    fake.addLog(80, transferLog(TOKEN_ADDRESS, OWNER, ADMIN_ADDRESS, 1_000_000n))
    fake.addLog(70, erc721TransferLog(NFT, ADMIN_ADDRESS, OWNER, 9n))
    fake.addLog(60, transferSingleLog(SEMI, ADMIN_ADDRESS, OWNER, ADMIN_ADDRESS, 4n, 2n))
    fake.addLog(
      50,
      transferBatchLog(SEMI, ADMIN_ADDRESS, ADMIN_ADDRESS, OWNER, [
        [1n, 5n],
        [2n, 6n],
      ]),
    )

    const result = await read()

    expect(result).toMatchObject({
      chain: "ethereum",
      address: OWNER,
      source: "transfer_logs",
      next_cursor: null,
      items_omitted: 0,
      zero_value_dropped: 0,
      coverage: { from_block: "0", to_block: "100", complete: true, unread_ranges: [], stopped: null },
      not_read: ["native_transfers", "internal_transfers", "block_times"],
    })
    expect(result.items.map((item) => [item.block, item.category, item.direction, item.token_id])).toEqual([
      ["90", "erc20", "in", null],
      ["80", "erc20", "out", null],
      ["70", "erc721", "in", "9"],
      ["60", "erc1155", "out", "4"],
      ["50", "erc1155", "in", "1"],
      ["50", "erc1155", "in", "2"],
    ])
    expect(result.items[0]).toEqual({
      hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      block: "90",
      time: null,
      category: "erc20",
      direction: "in",
      from: ADMIN_ADDRESS,
      to: OWNER,
      asset: { address: TOKEN_ADDRESS, symbol: "USDT" },
      amount: { raw: "2500000", decimals: 6, formatted: "2.5" },
      token_id: null,
    })
    expect(result.items[2]).toMatchObject({ asset: { address: NFT, symbol: "NFT" }, amount: null })
    expect(result.items[3]?.amount).toEqual({ raw: "2", decimals: null, formatted: null })
  })

  test("four scans over the same blocks: Transfer from and to the address, and ERC-1155 from and to it", async () => {
    const { fake, read } = setup()
    await read()
    const topic = `0x${"0".repeat(24)}${OWNER.slice(2).toLowerCase()}`
    const batches = [TOPICS.transferSingle, TOPICS.transferBatch]
    const filters = fake.requestsOf("eth_getLogs").map(([params]) => (params as { topics: unknown[] }).topics)
    expect(filters).toEqual([
      [TOPICS.transfer, topic],
      [TOPICS.transfer, null, topic],
      [batches, null, topic],
      [batches, null, null, topic],
    ])
  })

  test("a chain's own log of a native transfer is left out, uncounted and unlabelled; a token's transfer beside it is listed", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { symbol: "USDT", decimals: 6 })
    fake.addLog(90, nativeTransferLog(ADMIN_ADDRESS, OWNER, 10n ** 18n))
    fake.addLog(90, nativeTransferLog(OWNER, ADMIN_ADDRESS, 10n ** 18n))
    fake.addLog(90, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 2_500_000n))

    const result = await read()

    expect(result.items.map((item) => [item.category, item.asset.address])).toEqual([["erc20", TOKEN_ADDRESS]])
    expect(result.not_read).toEqual(["native_transfers", "internal_transfers", "block_times"])
    expect(JSON.stringify(fake.requestsOf("eth_call")).toLowerCase()).not.toContain(
      NATIVE_TRANSFER_LOG_ADDRESS.slice(2).toLowerCase(),
    )
  })

  test("with only a chain's own log of a native transfer, nothing is listed and no token is asked", async () => {
    const { fake, read } = setup()
    fake.addLog(90, nativeTransferLog(ADMIN_ADDRESS, OWNER, 1n))

    const result = await read()

    expect(result.items).toEqual([])
    expect(result.not_read).toEqual(["native_transfers", "internal_transfers", "block_times"])
    expect(fake.requestsOf("eth_call")).toHaveLength(0)
  })

  test("a transfer to oneself is listed once, as self", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    fake.addLog(90, transferLog(TOKEN_ADDRESS, OWNER, OWNER, 5n))
    const result = await read()
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ direction: "self", amount: { raw: "5" } })
  })

  test("zero-value token transfers from others are left out and counted, address poisoning's trace", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    fake.addLog(90, transferLog(TOKEN_ADDRESS, SPAMMER, OWNER, 0n))
    fake.addLog(91, transferLog(TOKEN_ADDRESS, OWNER, SPAMMER, 0n))
    fake.addLog(92, transferSingleLog(SEMI, SPAMMER, SPAMMER, OWNER, 1n, 0n))
    fake.addLog(93, transferLog(TOKEN_ADDRESS, SPAMMER, OWNER, 3n))

    const result = await read()

    expect(result.items.map((item) => item.block)).toEqual(["93", "91"])
    expect(result.zero_value_dropped).toBe(2)
  })

  test("the symbols and decimals of at most 15 tokens are read; the rest are raw and counted", async () => {
    const { fake, read } = setup()
    const tokens = Array.from({ length: 16 }, (_, index) => `0x${(index + 0x100).toString(16).padStart(40, "0")}`)
    tokens.forEach((token, index) => {
      fake.addErc20(token, { symbol: `T${index}`, decimals: 2 })
      fake.addLog(99 - index, transferLog(token, ADMIN_ADDRESS, OWNER, 150n))
    })

    const result = await read({ limit: 100 })

    expect(result.items).toHaveLength(16)
    expect(result.items.slice(0, 15).every((item) => item.amount?.formatted === "1.5")).toBe(true)
    expect(result.items[15]).toMatchObject({
      asset: { symbol: null },
      amount: { raw: "150", decimals: null, formatted: null },
    })
    expect(result.not_read).toContain("symbols and decimals of 1 tokens")
    expect(fake.requestsOf("eth_call").length).toBeGreaterThan(0)
  })

  test("a page is cut at the limit on a block boundary, and the cursor reads on from there: every transfer once", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    for (const block of [90, 90, 90, 80, 80, 40])
      fake.addLog(block, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, BigInt(block)))

    const first = await read({ limit: 4 })

    expect(first.items.map((item) => item.block)).toEqual(["90", "90", "90"])
    expect(decodeCursor(first.next_cursor!)).toEqual({ s: "logs", to: "80" })
    const second = await read({ limit: 4, cursor: first.next_cursor! })
    expect(second.items.map((item) => item.block)).toEqual(["80", "80", "40"])
    expect(second.next_cursor).toBeNull()
    expect(second.coverage).toMatchObject({ from_block: "0", to_block: "80" })
  })

  test("more transfers in one block than the limit: the limit are listed and the rest counted, never silently lost", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    for (let index = 0; index < 5; index++)
      fake.addLog(90, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, BigInt(index + 1)))
    fake.addLog(40, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 9n))

    const first = await read({ limit: 2 })

    expect(first.items).toHaveLength(2)
    expect(first.items_omitted).toBe(3)
    expect(decodeCursor(first.next_cursor!)).toEqual({ s: "logs", to: "89" })
    expect((await read({ limit: 2, cursor: first.next_cursor! })).items.map((item) => item.block)).toEqual(["40"])
  })

  test("the window is 50 000 blocks, and the cursor reaches the older ones", async () => {
    const { fake, read } = setup()
    fake.blockNumber = 200_000n
    fake.addErc20(TOKEN_ADDRESS)
    fake.addLog(199_999, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 1n))
    fake.addLog(120_000, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 2n))

    const first = await read()

    expect(first.items.map((item) => item.block)).toEqual(["199999"])
    expect(first.coverage).toMatchObject({ from_block: "150001", to_block: "200000", complete: true })
    expect(decodeCursor(first.next_cursor!)).toEqual({ s: "logs", to: "150000" })

    const second = await read({ cursor: first.next_cursor! })
    expect(second.items.map((item) => item.block)).toEqual(["120000"])
    expect(second.coverage).toMatchObject({ from_block: "100001", to_block: "150000" })
  })

  test("a scan that failed says so, lists what it could not read, and the cursor retries from where the blocks are unread", async () => {
    const { fake, read } = setup()
    fake.failLogs()

    const result = await read()

    expect(result.items).toEqual([])
    expect(result.coverage).toMatchObject({ complete: false, unread_ranges: [{ from: "0", to: "100" }] })
    expect(result.not_read).toContain(
      "transfer logs: upstream_error: Ethereum (public endpoint) refused eth_getLogs: internal error",
    )
    expect(decodeCursor(result.next_cursor!)).toEqual({ s: "logs", to: "100" })
  })

  test("an endpoint that caps the range under HTTP 400 does not fail the page: the newest transfers are listed, the rest unread", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    fake.maxLogRange = 2n
    fake.logRefusal = "http400"
    fake.addLog(99, transferLog(TOKEN_ADDRESS, ADMIN_ADDRESS, OWNER, 1n))

    const result = await read()

    expect(result.items.map((item) => item.block)).toEqual(["99"])
    expect(result.not_read.some((entry) => entry.includes("HTTP 400"))).toBe(false)
    expect(result.not_read.some((entry) => entry.startsWith("transfer logs:"))).toBe(false)
    expect(result.coverage).toMatchObject({
      complete: false,
      unread_ranges: [expect.objectContaining({ from: "0" })],
      stopped: "budget",
    })
  })

  test("a cursor that this tool did not make, or made for the other source, is invalid_argument", async () => {
    const logs = setup()
    const indexed = setup("ethereum", INDEXED_ENV)
    const bad = [
      "not a cursor!",
      Buffer.from('{"s":"alchemy"}').toString("base64url"),
      Buffer.from('{"s":"logs","to":"12","extra":1}').toString("base64url"),
      Buffer.from('{"s":"logs","to":"-1"}').toString("base64url"),
      Buffer.from("[]").toString("base64url"),
      "",
    ]
    for (const cursor of bad) {
      await expect(logs.read({ cursor })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(logs.read({ cursor: encodeCursor({ s: "alchemy", out: null, in: null }) })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("Alchemy"),
    })
    await expect(indexed.read({ cursor: encodeCursor({ s: "logs", to: "5" }) })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("transfer logs"),
    })
    expect(logs.fake.requests).toHaveLength(0)
  })

  test("limit is a whole number from 1 to 100, and an ENS name is resolved", async () => {
    const { fake, read } = setup()
    for (const limit of [0, 101, 1.5, -1]) {
      await expect(read({ limit })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    fake.addEnsName("me.eth", OWNER.toLowerCase())
    expect(await read({ address: "me.eth" })).toMatchObject({ address: OWNER, ens: "me.eth" })
  })
})

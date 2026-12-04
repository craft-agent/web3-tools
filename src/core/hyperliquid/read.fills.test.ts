import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, populateDexs } from "./read.account.fixtures"
import { FILL_COLUMNS } from "./read.fills.schema"
import { BASE, DAY, HOUR, SECOND, allRows, historyRig, isoMs } from "./read.history.fixtures"
import { populateSpot } from "./read.fixtures"
import { bodiesOf, readPages } from "./read.paging.fixtures"
import { FAKE_NOW } from "./testing"

const TID = 13
const CLOID = `0x${"ab".repeat(16)}`
const HASH = `0x${"1f".repeat(32)}`

describe("fills, the newest", () => {
  test("a row has the venue's figures, the notional exact and the time with its milliseconds", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFill({
      coin: "BTC",
      side: "B",
      price: "60000.5",
      size: "0.1",
      time: BASE + 123,
      fee: "-0.0012",
      closedPnl: "5.5",
      startPosition: "0.2",
      dir: "Close Short",
      crossed: false,
      oid: 77,
      tid: 88,
      hash: HASH,
      cloid: CLOID,
    })
    const result = await fills()

    expect(result.columns).toEqual([...FILL_COLUMNS])
    expect(result.rows).toEqual([
      [
        "2026-06-10T00:00:00.123Z",
        "BTC",
        "buy",
        "Close Short",
        "60000.5",
        "0.1",
        "6000.05",
        "-0.0012",
        "USDC",
        "5.5",
        "0.2",
        false,
        77,
        88,
        CLOID,
        HASH,
      ],
    ])
    expect(result).toMatchObject({
      network: "mainnet",
      address: ME.shown,
      window: null,
      next_cursor: null,
      newer: null,
    })
    expect(result.page).toEqual({ from: isoMs(BASE + 123), to: isoMs(BASE + 123) })
  })

  test("is one request, and gives the newest `limit` oldest first, saying older ones exist", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 5, from: BASE, stepMs: SECOND })
    const result = await fills({ limit: 3 })

    expect(result.rows.map((row) => row[TID])).toEqual([3, 4, 5])
    expect(result).toMatchObject({ earlier: "more", window: null, next_cursor: null })
    expect(result.rows_scanned).toBeUndefined()
    expect(fake.requests.map((request) => request.body)).toEqual([{ type: "userFills", user: ME.lower }])
  })

  test("says `none` when the answer held no more than the limit and was below the venue's cap", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 5, from: BASE, stepMs: SECOND })

    expect(await fills({ limit: 5 })).toMatchObject({ earlier: "none" })
    expect((await fills()).rows).toHaveLength(5)
  })

  test("says `unknown` when the answer was at the venue's 2000 and the filter left no more than the limit", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .addFillRun({ count: 5, from: BASE, stepMs: SECOND, coin: "BTC" })
      .addFillRun({ count: 2100, from: BASE + DAY, stepMs: SECOND, coin: "ETH" })
    const all = await fills({ limit: 500 })
    const btc = await fills({ coin: "BTC" })

    expect(all.earlier).toBe("more")
    expect(btc).toMatchObject({ earlier: "unknown", rows: [], rows_scanned: 2000, summary: null, page: null })
  })

  test("an address the venue has never seen reads as empty, with the note", async () => {
    const { fills } = historyRig()
    const result = await fills()

    expect(result).toMatchObject({ rows: [], extras: [], summary: null, earlier: "none", page: null })
    expect(result.note).toContain("newest 10000 fills")
  })

  test("`end` without `start` is refused before any request, and so is `dex` without `coin`", async () => {
    const { fake, call } = historyRig()
    const end = await toolError(call("fills", { address: ME.shown, end: isoMs(BASE) }))
    const dex = await toolError(call("fills", { address: ME.shown, dex: "xyz" }))

    expect(end.code).toBe("invalid_argument")
    expect(end.message).toContain("`end` needs `start`")
    expect(dex.code).toBe("invalid_argument")
    expect(fake.requests).toHaveLength(0)
  })
})

describe("fills, a window", () => {
  test("reads from `start` to `end`, both inclusive, oldest first, with the window's times to the millisecond", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 10, from: BASE, stepMs: SECOND })
    const result = await fills({ start: isoMs(BASE + 2 * SECOND), end: isoMs(BASE + 6 * SECOND) })

    expect(result.rows.map((row) => row[TID])).toEqual([3, 4, 5, 6, 7])
    expect(result.rows[0]?.[0]).toBe("2026-06-10T00:00:02.000Z")
    expect(result).toMatchObject({
      window: { start: "2026-06-10T00:00:02.000Z", end: "2026-06-10T00:00:06.000Z" },
      page: { from: "2026-06-10T00:00:02.000Z", to: "2026-06-10T00:00:06.000Z" },
      newer: "end",
      next_cursor: null,
      earlier: null,
    })
    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "userFillsByTime", user: ME.lower, startTime: BASE + 2 * SECOND, endTime: BASE + 6 * SECOND },
    ])
  })

  test("ends now unless told, now being the clock the tool was given, to the millisecond", async () => {
    const { fake, fills } = historyRig()
    const result = await fills({ start: isoMs(BASE) })

    expect(result.window).toEqual({ start: isoMs(BASE), end: isoMs(FAKE_NOW) })
    expect(bodiesOf(fake, "userFillsByTime")[0]).toMatchObject({ endTime: FAKE_NOW })
  })

  test("pages forward from `start`, `limit` rows a page", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 7, from: BASE, stepMs: SECOND })
    const pages = await readPages(fills, { start: isoMs(BASE), end: isoMs(BASE + HOUR), limit: 3 })

    expect(pages.map((page) => page.rows.map((row) => row[TID]))).toEqual([[1, 2, 3], [4, 5, 6], [7]])
    expect(pages.map((page) => page.newer)).toEqual(["more", "more", "end"])
    expect(allRows(pages)).toHaveLength(7)
  })
})

describe("fills, by coin", () => {
  function mixed() {
    const rig = historyRig()
    const account = rig.fake.mainnet.account(ME.lower)
    for (let index = 0; index < 10; index++) {
      account.addFill({
        coin: index % 2 === 0 ? "BTC" : "ETH",
        side: "B",
        price: "10.0",
        size: "1.0",
        time: BASE + index,
      })
    }
    return rig
  }

  test("keeps the fills of the market the coin resolves to and counts how many rows were scanned", async () => {
    const { fills } = mixed()
    const result = await fills({ coin: "BTC", start: isoMs(BASE), end: isoMs(BASE + HOUR) })

    expect(result.rows.map((row) => row[1])).toEqual(["BTC", "BTC", "BTC", "BTC", "BTC"])
    expect(result.rows_scanned).toBe(10)
    expect((await fills({ coin: "BTC" })).rows_scanned).toBe(10)
  })

  test("pages through the filtered rows without losing or repeating one, scanning only what a page needs", async () => {
    const { fills } = mixed()
    const pages = await readPages(fills, { coin: "BTC", start: isoMs(BASE), end: isoMs(BASE + HOUR), limit: 2 })

    expect(allRows(pages).map((row) => row[TID])).toEqual([1, 3, 5, 7, 9])
    expect(pages.map((page) => page.rows_scanned)).toEqual([4, 4, 2])
  })

  test("takes a spot pair by its tokens' names or by its index, and a perp of a builder dex by its prefix or with `dex`", async () => {
    const { fake, fills } = historyRig()
    populateSpot(fake)
    populateDexs(fake)
    fake.mainnet
      .account(ME.lower)
      .addFill({ coin: "@107", side: "A", price: "30.0", size: "2.0", time: BASE })
      .addFill({ coin: "xyz:GOLD", side: "B", price: "2400.0", size: "1.0", time: BASE + 1 })
      .addFill({ coin: "BTC", side: "B", price: "60000.0", size: "1.0", time: BASE + 2 })
    const args = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }

    expect((await fills({ ...args, coin: "HYPE/USDC" })).rows.map((row) => row[1])).toEqual(["@107"])
    expect((await fills({ ...args, coin: "@107" })).rows.map((row) => row[1])).toEqual(["@107"])
    expect((await fills({ ...args, coin: "xyz:GOLD" })).rows.map((row) => row[1])).toEqual(["xyz:GOLD"])
    expect((await fills({ ...args, coin: "GOLD", dex: "xyz" })).rows.map((row) => row[1])).toEqual(["xyz:GOLD"])
  })

  test("a coin the venue does not list is not_found, before the fills are asked", async () => {
    const { fake, call } = mixed()
    const error = await toolError(call("fills", { address: ME.shown, coin: "NOPE" }))

    expect(error.code).toBe("not_found")
    expect(fake.requests.some((request) => request.type === "userFills")).toBe(false)
  })
})

describe("fills, aggregated", () => {
  function partials() {
    const rig = historyRig()
    rig.fake.mainnet
      .account(ME.lower)
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "0.4", time: BASE, oid: 5, fee: "0.01" })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "0.6", time: BASE, oid: 5, fee: "0.02" })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "1.0", time: BASE + 1, oid: 6 })
    return rig
  }

  test("asks the venue to merge the partial fills of one order, and only when told to", async () => {
    const { fake, fills } = partials()
    const args = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }
    const plain = await fills(args)
    const merged = await fills({ ...args, aggregate: true })

    expect(plain.rows).toHaveLength(3)
    expect(merged.rows.map((row) => [row[5], row[7]])).toEqual([
      ["1.0", "0.03"],
      ["1.0", "0.01"],
    ])
    const [first, second] = bodiesOf(fake, "userFillsByTime")
    expect(first).not.toHaveProperty("aggregateByTime")
    expect(second).toMatchObject({ aggregateByTime: true })
  })

  test("applies to the newest fills too", async () => {
    const { fake, fills } = partials()
    const merged = await fills({ aggregate: true })

    expect(merged.rows).toHaveLength(2)
    expect(bodiesOf(fake, "userFills")[0]).toEqual({ type: "userFills", user: ME.lower, aggregateByTime: true })
  })
})

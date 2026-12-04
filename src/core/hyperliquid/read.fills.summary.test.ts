import { describe, expect, test } from "bun:test"
import { ME } from "./read.account.fixtures"
import { populateSpot } from "./read.fixtures"
import { BASE, HOUR, SECOND, allRows, historyRig, isoMs } from "./read.history.fixtures"
import { readPages } from "./read.paging.fixtures"

const TID = 13
const KEPT =
  "The venue serves only an account's newest 10000 fills, so a window that reaches before them reads as if it had none."
const GAP =
  "Between `start` and the first fill here the venue gave nothing: either the account had no fills then, or they are older than the newest 10000 the venue serves. This read cannot tell which."
const EMPTY =
  "The venue gave no fills for this window: either the account had none then, or they are older than the newest 10000 the venue serves. This read cannot tell which."
const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }

function summarized() {
  const rig = historyRig()
  populateSpot(rig.fake)
  rig.fake.mainnet
    .account(ME.lower)
    .addFill({
      coin: "BTC",
      side: "B",
      price: "60000.5",
      size: "0.1",
      time: BASE,
      fee: "-0.0012",
      closedPnl: "5.5",
      crossed: false,
      twapId: 9,
    })
    .addFill({
      coin: "ETH",
      side: "A",
      price: "3000.25",
      size: "2.0",
      time: BASE + 1,
      fee: "1.5",
      closedPnl: "-2.25",
      liquidation: { liquidatedUser: ME.lower, markPx: "2990.0", method: "market" },
    })
    .addFill({
      coin: "@107",
      side: "B",
      price: "30.1",
      size: "10.0",
      time: BASE + 2,
      fee: "0.05",
      feeToken: "HYPE",
      builderFee: "0.01",
    })
    .addFill({
      coin: "BTC",
      side: "B",
      price: "60001.0",
      size: "0.2",
      time: BASE + 3,
      fee: "-0.0008",
      closedPnl: "1.25",
      crossed: false,
      builderFee: "0.0003",
      cloid: null,
    })
  return rig
}

describe("fills, the summary and the extras", () => {
  test("sums the page exactly: a rebate stays negative and two fee tokens stay apart", async () => {
    const { fills } = summarized()
    const { summary } = await fills(WINDOW)

    expect(summary).toEqual({
      fills: 4,
      volume: "24301.75",
      closed_pnl: "4.5",
      fees: [
        { token: "HYPE", amount: "0.05" },
        { token: "USDC", amount: "1.498" },
      ],
      builder_fees: [
        { token: "HYPE", amount: "0.01" },
        { token: "USDC", amount: "0.0003" },
      ],
      taker_fills: 2,
      maker_fills: 2,
      coins: 3,
    })
  })

  test("is over the page alone, so a second page sums its own rows", async () => {
    const { fills } = summarized()
    const pages = await readPages(fills, { ...WINDOW, limit: 3 })

    expect(pages.map((page) => page.summary?.fills)).toEqual([3, 1])
    expect(pages[1]?.summary).toMatchObject({
      volume: "12000.2",
      closed_pnl: "1.25",
      fees: [{ token: "USDC", amount: "-0.0008" }],
    })
  })

  test("lists the builder fee, the liquidation and the TWAP of the rows that have them, by the index of their row", async () => {
    const { fills } = summarized()
    const { extras, rows } = await fills(WINDOW)

    expect(extras).toEqual([
      { row: 0, twap_id: 9 },
      { row: 1, liquidation: { mark: "2990.0", method: "market", liquidated_user: ME.shown } },
      { row: 2, builder_fee: "0.01" },
      { row: 3, builder_fee: "0.0003" },
    ])
    expect(rows[3]?.[14]).toBeNull()
  })

  test("a builder fee of 0 is no extra, and the row's fee is the venue's, builder fee included", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .addFill({ coin: "BTC", side: "B", price: "10.0", size: "1.0", time: BASE, builderFee: "0.0", fee: "0.5" })
    const result = await fills(WINDOW)

    expect(result.extras).toEqual([])
    expect(result.rows[0]?.[7]).toBe("0.5")
    expect(result.summary?.builder_fees).toEqual([])
  })
})

describe("fills and the venue's 10000", () => {
  test("every result says the venue serves only an account's newest 10000 fills", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 5, from: BASE, stepMs: SECOND })
    const first = await fills({ ...WINDOW, limit: 2 })
    const results = [
      await fills(),
      first,
      await fills({ start: isoMs(BASE + HOUR) }),
      await fills({ start: WINDOW.start, limit: 2, cursor: first.next_cursor }),
    ]

    for (const result of results) expect(result.note).toContain("newest 10000 fills")
  })

  test("a window whose first fill is at its start makes no claim about the stretch before it", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 5, from: BASE, stepMs: SECOND })
    const first = await fills({ ...WINDOW, limit: 2 })
    const next = await fills({ start: WINDOW.start, limit: 2, cursor: first.next_cursor })

    expect(first.note).not.toContain("cannot tell")
    expect(next.note).not.toContain("cannot tell")
  })

  test("an empty window, or one whose first fill is after its start, says it cannot tell no fills from the venue's cut", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 5, from: BASE + HOUR / 2, stepMs: SECOND })
    const empty = await fills({ start: isoMs(BASE), end: isoMs(BASE + 1000) })
    const late = await fills(WINDOW)

    for (const result of [empty, late]) {
      expect(result.note).toContain("This read cannot tell which.")
      expect(result.earlier).toBeNull()
    }
    expect(empty.note).toBe(`${KEPT} ${EMPTY}`)
    expect(late.note).toBe(`${KEPT} ${GAP}`)
    expect(empty).toMatchObject({ rows: [], newer: "end" })
  })

  test("a window before an account's newest 10000 reads empty, with the note and no claim that it had none", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 10_100, from: BASE, stepMs: SECOND })
    const before = await fills({ start: isoMs(BASE), end: isoMs(BASE + 50 * SECOND) })
    const reached = await fills({ start: isoMs(BASE), end: isoMs(BASE + 100 * SECOND) })

    expect(before).toMatchObject({ rows: [], page: null, summary: null, earlier: null, newer: "end" })
    expect(before.note).toBe(`${KEPT} ${EMPTY}`)
    expect(reached.rows.map((row) => row[TID])).toEqual([101])
    expect(reached.note).toBe(`${KEPT} ${GAP}`)
  })

  test("a whole window over more than 10000 fills reads the newest 10000, each once", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 10_100, from: BASE, stepMs: SECOND })
    const pages = await readPages(fills, { start: isoMs(BASE), end: isoMs(BASE + 3 * HOUR), limit: 500 }, 60)
    const tids = allRows(pages).map((row) => row[TID] as number)

    expect(tids).toHaveLength(10_000)
    expect(tids[0]).toBe(101)
    expect(tids.at(-1)).toBe(10_100)
    expect(new Set(tids).size).toBe(10_000)
  })
})

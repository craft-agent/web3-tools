import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME } from "./read.account.fixtures"
import { BASE, HOUR, allRows, historyRig, isoMs } from "./read.history.fixtures"
import { bodiesOf, readPages } from "./read.paging.fixtures"
import { fakeLedgerDelta } from "./testing"

const START = Date.UTC(2026, 4, 1)
const TID = 13

function cursorOf(text: string | null): Record<string, unknown> {
  return JSON.parse(Buffer.from(text!, "base64url").toString("utf8")) as Record<string, unknown>
}

describe("a forward read", () => {
  test("reads a window through with every row once when pages end inside a millisecond", async () => {
    const { fake, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 23, from: BASE + 5, stepMs: 1, perStep: 5 })
    const args = { start: isoMs(BASE), end: isoMs(BASE + HOUR), limit: 3 }
    const pages = await readPages(fills, args)

    expect(allRows(pages).map((row) => row[TID])).toEqual(Array.from({ length: 23 }, (_, index) => index + 1))
    expect(pages.map((page) => page.rows.length)).toEqual([3, 3, 3, 3, 3, 3, 3, 2])
    expect(pages.map((page) => page.newer)).toEqual([...Array(7).fill("more"), "end"])
    expect(pages[7]?.next_cursor).toBeNull()
    expect(cursorOf(pages[0]!.next_cursor)).toMatchObject({ from: BASE + 5, skip: 3, start: BASE, end: BASE + HOUR })
    const requests = bodiesOf(fake, "userFillsByTime")
    expect(requests).toHaveLength(8)
    expect(requests[0]).toMatchObject({ startTime: BASE, endTime: BASE + HOUR })
    expect(requests[1]).toMatchObject({ startTime: BASE + 5, endTime: BASE + HOUR })
    expect(pages[1]?.window).toEqual({ start: isoMs(BASE), end: isoMs(BASE + HOUR) })
  })

  test("follows an answer exactly at a cap with an empty one, which ends the read", async () => {
    const { fake, payments } = historyRig()
    fake.mainnet.account(ME.lower).addFundingPayments({ coin: "BTC", from: START, count: 500, usdc: "-0.1" })
    const pages = await readPages(payments, { start: isoMs(START), end: isoMs(BASE), limit: 500 })

    expect(pages.map((page) => [page.rows.length, page.newer])).toEqual([
      [500, "more"],
      [0, "end"],
    ])
    expect(pages[1]).toMatchObject({ page: null, next_cursor: null, summary: null })
    expect(bodiesOf(fake, "userFunding")).toHaveLength(2)
  })

  test("ends the read on an answer below the documented 500 without another request", async () => {
    const { fake, payments } = historyRig()
    fake.mainnet.account(ME.lower).addFundingPayments({ coin: "BTC", from: START, count: 499, usdc: "-0.1" })
    const result = await payments({ start: isoMs(START), end: isoMs(BASE), limit: 500 })

    expect(result).toMatchObject({ newer: "end", next_cursor: null })
    expect(result.rows).toHaveLength(499)
    expect(bodiesOf(fake, "userFunding")).toHaveLength(1)
  })

  test("does not rely on the venue's cap: the same updates are read with a cap of 500 and of 2000", async () => {
    const reads: string[][] = []
    for (const cap of [500, 2000]) {
      const { fake, ledger } = historyRig()
      const account = fake.mainnet.account(ME.lower).setLedgerCap(cap)
      for (let index = 0; index < 1200; index++) {
        account.addLedgerUpdate({
          time: BASE + index * 1000,
          delta: fakeLedgerDelta("deposit", { usdc: `${index}.0` }),
        })
      }
      const pages = await readPages(ledger, { start: isoMs(BASE), end: isoMs(BASE + HOUR * 2), limit: 200 })
      reads.push(pages.flatMap((page) => page.entries.map((entry) => entry.usdc!)))
    }

    expect(reads[0]).toEqual(reads[1])
    expect(reads[0]).toHaveLength(1200)
  })

  test("stops with an error where more rows share one millisecond than one answer holds, never looping", async () => {
    const { fake, ledger } = historyRig()
    const account = fake.mainnet.account(ME.lower).setLedgerCap(500)
    for (let index = 0; index < 600; index++) account.addLedgerUpdate({ time: BASE, delta: fakeLedgerDelta("deposit") })

    await expect(readPages(ledger, { start: isoMs(BASE), end: isoMs(BASE + HOUR), limit: 200 })).rejects.toMatchObject({
      code: "upstream_error",
      message: expect.stringContaining("more rows at"),
    })
  })

  test("an answer with fewer rows at the cursor's time than it already gave is an unexpected answer", async () => {
    const { fake, call, fills } = historyRig()
    fake.mainnet.account(ME.lower).addFillRun({ count: 6, from: BASE + 5, stepMs: 1, perStep: 6 })
    const args = { start: isoMs(BASE), limit: 4 }
    const first = await fills({ ...args, end: isoMs(BASE + HOUR) })
    fake.inject("mainnet", "userFillsByTime", {
      json: fake.mainnet
        .account(ME.lower)
        .fillsByTimeAnswer(BASE, BASE + HOUR, false)
        .slice(0, 3),
    })
    const error = await toolError(call("fills", { address: ME.shown, ...args, cursor: first.next_cursor }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of fills.")
  })

  test.each([
    ["rows that are not in ascending time", (rows: unknown[]) => [...rows].reverse()],
    ["a row before the window", (rows: unknown[]) => [{ ...(rows[0] as object), time: BASE - 1 }, ...rows]],
    ["a row after the window", (rows: unknown[]) => [...rows, { ...(rows[0] as object), time: BASE + 2 * HOUR }]],
  ])("%s is an unexpected answer", async (_label, change) => {
    const { fake, call } = historyRig()
    const account = fake.mainnet.account(ME.lower).addFillRun({ count: 3, from: BASE + 1000, stepMs: 1000 })
    fake.inject("mainnet", "userFillsByTime", { json: change(account.fillsByTimeAnswer(BASE, BASE + HOUR, false)) })
    const error = await toolError(call("fills", { address: ME.shown, start: isoMs(BASE), end: isoMs(BASE + HOUR) }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of fills.")
  })
})

describe("a forward cursor", () => {
  async function firstPage(extra: Record<string, unknown> = {}) {
    const rig = historyRig()
    rig.fake.mainnet.account(ME.lower).addFillRun({ count: 6, from: BASE + 1000, stepMs: 1000, coin: "BTC" })
    const args = { start: isoMs(BASE), end: isoMs(BASE + HOUR), limit: 2, ...extra }
    const page = await rig.fills(args)
    return { ...rig, args, cursor: page.next_cursor! }
  }

  test("continues the read when it is used as given with the same arguments, the window held by it", async () => {
    const { fills, args, cursor } = await firstPage()
    const { end: _end, ...rest } = args
    const next = await fills({ ...rest, cursor })

    expect(next.window).toEqual({ start: isoMs(BASE), end: isoMs(BASE + HOUR) })
    expect(next.rows.map((row) => row[TID])).toEqual([3, 4])
  })

  test("made for another address, network, method, coin, `aggregate` or window is refused", async () => {
    const { call, args, cursor } = await firstPage({ coin: "BTC" })
    const { end: _end, ...rest } = args
    const cases: [string, Record<string, unknown>, string][] = [
      ["fills", { ...rest, address: "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359" }, "another address"],
      ["fills", { ...rest, network: "testnet" }, "another network"],
      ["payments", { start: rest.start, cursor }, "another method"],
      ["fills", { ...rest, coin: "ETH" }, "another coin"],
      ["fills", { ...rest, coin: undefined }, "another coin"],
      ["fills", { ...rest, aggregate: true }, "another `aggregate` setting"],
      ["fills", { ...rest, start: isoMs(BASE + 1) }, "another window"],
    ]
    for (const [method, changed, message] of cases) {
      const error = await toolError(call(method, { address: ME.shown, ...rest, cursor, ...changed }))

      expect(error.code).toBe("invalid_argument")
      expect(error.message).toContain(message)
    }
  })

  test("with an `end` is refused before any request, and so is text that is no cursor", async () => {
    const { call, fake, args, cursor } = await firstPage()
    const before = fake.requests.length

    const withEnd = await toolError(call("fills", { address: ME.shown, ...args, cursor }))
    const nonsense = await toolError(call("fills", { address: ME.shown, start: args.start, cursor: "not a cursor" }))

    expect(withEnd.message).toContain("`end` is held by the cursor")
    expect(nonsense.message).toContain("not one this tool gave")
    expect(fake.requests.length).toBe(before)
  })
})

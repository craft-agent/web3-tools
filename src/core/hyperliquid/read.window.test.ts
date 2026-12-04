import { describe, expect, test } from "bun:test"
import { decodeCursor, encodeCursor, type PageCursor } from "./cursor"
import { HOUR_MS, pageBounds, pagedFields, settlePage, windowOf, within } from "./read.window"

const NOW = Date.UTC(2026, 11, 4, 12, 34, 56, 789)
const PACING = { step: HOUR_MS, lookback: 10 * HOUR_MS }
const DEC_FIRST = Date.UTC(2026, 11, 1)
const SCOPE = { method: "funding", network: "mainnet", coin: "BTC", interval: null } as const

const at = (hours: number) => DEC_FIRST + hours * HOUR_MS
const rowsAt = (...hours: number[]) => hours.map((hour) => ({ time: at(hour) }))

function refusal(run: () => unknown): Error & { code?: string } {
  try {
    run()
  } catch (error) {
    return error as Error & { code?: string }
  }
  throw new Error("It was accepted")
}

describe("windowOf", () => {
  test("ends now and starts one page before, unless given", () => {
    expect(windowOf({}, null, PACING, NOW)).toEqual({ start: NOW - 10 * HOUR_MS, end: NOW })
    expect(windowOf({ end: "2026-12-02" }, null, PACING, NOW)).toEqual({ start: at(24 - 10), end: at(24) })
    expect(windowOf({ start: "2026-11-01", end: "2026-12-01" }, null, PACING, NOW)).toEqual({
      start: Date.UTC(2026, 10, 1),
      end: DEC_FIRST,
    })
    expect(windowOf({ start: "2026-12-01" }, null, PACING, NOW)).toEqual({ start: DEC_FIRST, end: NOW })
  })

  test("refuses a start after the end, and an end more than a step ahead of now, before anything is asked", () => {
    expect(refusal(() => windowOf({ start: "2026-12-02", end: "2026-12-01" }, null, PACING, NOW)).message).toContain(
      "`start` is after `end`",
    )
    expect(refusal(() => windowOf({ end: "2026-12-05" }, null, PACING, NOW)).message).toContain("future")
    expect(windowOf({ end: new Date(NOW + HOUR_MS).toISOString() }, null, PACING, NOW).end).toBe(NOW + HOUR_MS)
  })

  test("names the field of a time that is none", () => {
    expect(refusal(() => windowOf({ start: "1764547200" }, null, PACING, NOW)).message).toContain("`start`")
    expect(refusal(() => windowOf({ end: "tomorrow" }, null, PACING, NOW)).message).toContain("`end`")
  })

  test("is the cursor's window with a cursor: its start, and its end that no `end` may replace", () => {
    const cursor: PageCursor = { ...SCOPE, start: DEC_FIRST, end: at(30) }

    expect(windowOf({}, cursor, PACING, NOW)).toEqual({ start: DEC_FIRST, end: at(30) })
    expect(windowOf({ start: "2026-12-01" }, cursor, PACING, NOW)).toEqual({ start: DEC_FIRST, end: at(30) })
    expect(refusal(() => windowOf({ end: "2026-12-02" }, cursor, PACING, NOW)).message).toContain("leave `end` out")
    const other = refusal(() => windowOf({ start: "2026-11-30" }, cursor, PACING, NOW))
    expect(other.code).toBe("invalid_argument")
    expect(other.message).toContain("another window")
  })
})

describe("pageBounds", () => {
  test("looks back from the end, but never before the window's start", () => {
    expect(pageBounds(at(0), at(30), 10 * HOUR_MS)).toEqual({ from: at(20), to: at(30) })
    expect(pageBounds(at(25), at(30), 10 * HOUR_MS)).toEqual({ from: at(25), to: at(30) })
    expect(pageBounds(at(30), at(30), 10 * HOUR_MS)).toEqual({ from: at(30), to: at(30) })
  })
})

describe("settlePage", () => {
  const bounds = { from: at(20), to: at(30) }

  test("a page that does not reach the start goes on from just before its own", () => {
    const settled = settlePage(rowsAt(21, 25, 30), bounds, at(0), false, 10)

    expect(settled).toEqual({ rows: rowsAt(21, 25, 30), nextEnd: at(20) - 1, older: "more" })
  })

  test("a page that reaches the start ends the read, and says the start was reached", () => {
    expect(settlePage(rowsAt(20, 21), bounds, at(20), false, 10)).toEqual({
      rows: rowsAt(20, 21),
      nextEnd: null,
      older: "start",
    })
  })

  test("more rows than the limit keep the newest and go on from just before the oldest kept, so none is lost", () => {
    const settled = settlePage(rowsAt(20, 21, 22, 23), bounds, at(20), false, 3)

    expect(settled).toEqual({ rows: rowsAt(21, 22, 23), nextEnd: at(21) - 1, older: "more" })
  })

  test("an empty page ends the read as none, where the window starts before what the venue keeps as cut", () => {
    expect(settlePage([], bounds, at(0), false, 10)).toEqual({ rows: [], nextEnd: null, older: "none" })
    expect(settlePage([], bounds, at(0), true, 10)).toEqual({ rows: [], nextEnd: null, older: "cut" })
  })

  test("a page with rows that reaches the start is start, whether or not the window starts before what the venue keeps", () => {
    expect(settlePage(rowsAt(21), bounds, at(20), true, 10).older).toBe("start")
    expect(settlePage(rowsAt(21), bounds, at(5), true, 10).older).toBe("more")
  })
})

describe("within", () => {
  test("keeps the rows whose time is inside the bounds, both inclusive: each other belongs to the page that covers its time", () => {
    expect(within(rowsAt(19, 20, 25, 30, 31), { from: at(20), to: at(30) })).toEqual(rowsAt(20, 25, 30))
  })
})

describe("pagedFields", () => {
  const window = { start: DEC_FIRST, end: at(30) }

  test("names the window and the page, and a cursor that continues the same window before the page", () => {
    const fields = pagedFields(window, { rows: rowsAt(21, 25), nextEnd: at(21) - 1, older: "more" }, SCOPE)

    expect(fields).toMatchObject({
      window: { start: "2026-12-01T00:00:00Z", end: "2026-12-02T06:00:00Z" },
      page: { from: "2026-12-01T21:00:00Z", to: "2026-12-02T01:00:00Z" },
      older: "more",
    })
    expect(decodeCursor(fields.next_cursor!, SCOPE)).toEqual({ ...SCOPE, start: DEC_FIRST, end: at(21) - 1 })
  })

  test("has no page and no cursor for an empty page that ends the read", () => {
    expect(pagedFields(window, { rows: [], nextEnd: null, older: "none" }, SCOPE)).toMatchObject({
      page: null,
      next_cursor: null,
      older: "none",
    })
    expect(encodeCursor({ ...SCOPE, start: 1, end: 2 })).toEqual(expect.any(String))
  })
})

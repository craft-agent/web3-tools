import { describe, expect, test } from "bun:test"
import { isoTime, isoTimeMs, parseTime } from "./time"

const DEC_FIRST = Date.UTC(2026, 11, 1)
const HALF_HOUR = 30 * 60 * 1000

function refusal(text: string, name = "start"): Error & { code?: string } {
  try {
    parseTime(text, name)
  } catch (error) {
    return error as Error & { code?: string }
  }
  throw new Error(`"${text}" was accepted`)
}

describe("isoTimeMs and isoTime", () => {
  test("write UTC to the second, from milliseconds and from seconds", () => {
    expect(isoTimeMs(Date.UTC(2026, 11, 1, 6, 30, 5, 999))).toBe("2026-12-01T06:30:05Z")
    expect(isoTimeMs(0)).toBe("1970-01-01T00:00:00Z")
    expect(isoTime(DEC_FIRST / 1000)).toBe("2026-12-01T00:00:00Z")
  })

  test("keep the milliseconds, padded to three digits, when asked", () => {
    expect(isoTimeMs(Date.UTC(2026, 11, 1, 6, 30, 5, 7), { keepMilliseconds: true })).toBe("2026-12-01T06:30:05.007Z")
    expect(isoTimeMs(DEC_FIRST, { keepMilliseconds: true })).toBe("2026-12-01T00:00:00.000Z")
    expect(isoTimeMs(Date.UTC(2026, 11, 1, 6, 30, 5, 7), { keepMilliseconds: false })).toBe("2026-12-01T06:30:05Z")
  })

  test("what keeps the milliseconds is read back by parseTime to the same millisecond", () => {
    const ms = Date.UTC(2026, 11, 1, 6, 30, 5, 7)

    expect(parseTime(isoTimeMs(ms, { keepMilliseconds: true }), "start")).toBe(ms)
  })
})

describe("parseTime accepts", () => {
  test("a date as midnight UTC", () => {
    expect(parseTime("2026-12-01", "start")).toBe(DEC_FIRST)
    expect(parseTime("2024-02-29", "start")).toBe(Date.UTC(2024, 1, 29))
  })

  test("a date-time with Z, with or without seconds and milliseconds", () => {
    expect(parseTime("2026-12-01T06:30:00Z", "end")).toBe(DEC_FIRST + 6 * 3600_000 + HALF_HOUR)
    expect(parseTime("2026-12-01T06:30Z", "end")).toBe(DEC_FIRST + 6 * 3600_000 + HALF_HOUR)
    expect(parseTime("2026-12-01T00:00:01.5Z", "end")).toBe(DEC_FIRST + 1500)
    expect(parseTime("2026-12-01T00:00:01.123Z", "end")).toBe(DEC_FIRST + 1123)
  })

  test("a date-time with an offset, which is taken off to give UTC", () => {
    expect(parseTime("2026-12-01T15:30:00+09:00", "end")).toBe(DEC_FIRST + 6 * 3600_000 + HALF_HOUR)
    expect(parseTime("2026-11-30T20:00:00-04:00", "end")).toBe(DEC_FIRST)
  })

  test("the first and the last moment of the years allowed, in UTC", () => {
    expect(parseTime("2010-01-01", "start")).toBe(Date.UTC(2010, 0, 1))
    expect(parseTime("2100-12-31T23:59:59Z", "start")).toBe(Date.UTC(2100, 11, 31, 23, 59, 59))
  })
})

describe("parseTime refuses, naming the field and the form", () => {
  test.each([
    ["a bare number of seconds", "1764547200"],
    ["a bare number of milliseconds", "1764547200000"],
    ["a date-time without a zone", "2026-12-01T06:30:00"],
    ["a date with a zone", "2026-12-01Z"],
    ["a date in another order", "12/01/2026"],
    ["a date without its zeros", "2026-1-1"],
    ["a space for the T", "2026-12-01 06:30:00Z"],
    ["a lower-case z", "2026-12-01T06:30:00z"],
    ["an offset without its colon", "2026-12-01T06:30:00+0900"],
    ["a month that does not exist", "2026-13-01"],
    ["a day that does not exist", "2026-02-30"],
    ["a leap day of a year with none", "2026-02-29"],
    ["an hour that does not exist", "2026-12-01T24:00:00Z"],
    ["a minute that does not exist", "2026-12-01T06:60:00Z"],
    ["a second that does not exist", "2026-12-01T06:30:60Z"],
    ["an offset hour that does not exist", "2026-12-01T06:30:00+24:00"],
    ["an offset minute that does not exist", "2026-12-01T06:30:00+09:60"],
    ["a year before 2010", "2009-12-31"],
    ["a year before 2010 in UTC, however it is written", "2010-01-01T00:00:00+09:00"],
    ["a year after 2100", "2101-01-01"],
    ["an empty text", ""],
    ["words", "yesterday"],
  ])("%s", (_label, text) => {
    const error = refusal(text, "end")

    expect(error.code).toBe("invalid_argument")
    expect(error.message).toContain("`end`")
    expect(error.message).toContain("ISO 8601")
    expect(error.message).toContain("2026-12-01")
  })
})

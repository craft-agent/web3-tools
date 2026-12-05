import { ToolError } from "./errors"

const MS_PER_SECOND = 1000
const MS_PER_MINUTE = 60 * MS_PER_SECOND
const SECONDS_PER_MINUTE = 60
const MINUTES_PER_HOUR = 60
const HOURS_PER_DAY = 24

/** The first and the last year a time argument may name; a time outside them is a typo, not a date. */
const MIN_YEAR = 2010
const MAX_YEAR = 2100
const MIN_TIME_MS = Date.UTC(MIN_YEAR, 0, 1)
const MAX_TIME_MS = Date.UTC(MAX_YEAR + 1, 0, 1) - 1

/** A date, then a time of day with a zone or not: `2026-12-01`, `2026-12-01T06:30:00Z`, `2026-12-01T15:30+09:00`. */
const TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2})))?$/

/**
 * `ms` since the epoch as an ISO 8601 time in UTC, to the second; with `keepMilliseconds` the three digits of the
 * milliseconds are kept (`2026-12-01T06:30:05.007Z`), for rows whose order matters within a second.
 */
export function isoTimeMs(ms: number, options: { keepMilliseconds?: boolean } = {}): string {
  const text = new Date(ms).toISOString()
  return options.keepMilliseconds === true ? text : text.replace(/\.\d{3}Z$/, "Z")
}

/** `seconds` since the epoch as an ISO 8601 time in UTC, to the second. */
export function isoTime(seconds: number): string {
  return isoTimeMs(seconds * MS_PER_SECOND)
}

function invalidTime(name: string): ToolError {
  return new ToolError(
    "invalid_argument",
    `\`${name}\` must be an ISO 8601 date (\`2026-12-01\`, midnight UTC) or date-time with a zone (\`2026-12-01T06:30:00Z\` or \`2026-12-01T15:30:00+09:00\`) between ${MIN_YEAR} and ${MAX_YEAR}; a bare number is never a time, since seconds and milliseconds cannot be told apart.`,
  )
}

/**
 * The milliseconds since the epoch of `text`, an ISO 8601 date (midnight UTC) or date-time that ends in `Z` or an
 * offset (`+09:00`). Anything else, a time without a zone, a bare number, a date that does not exist and a time
 * before 2010 or after 2100, is `invalid_argument` naming `name`.
 */
export function parseTime(text: string, name: string): number {
  const match = TIME_PATTERN.exec(text)
  if (!match) throw invalidTime(name)
  const [, year, month, day, hour, minute, second, fraction, zone, sign, offsetHour, offsetMinute] = match
  const [y, mo, d, h, mi, s, oh, om] = [year, month, day, hour, minute, second, offsetHour, offsetMinute].map((part) =>
    Number(part ?? 0),
  )
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s))
  const dateExists = date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
  const clockExists = h < HOURS_PER_DAY && mi < MINUTES_PER_HOUR && s < SECONDS_PER_MINUTE
  if (!dateExists || !clockExists || oh >= HOURS_PER_DAY || om >= MINUTES_PER_HOUR) throw invalidTime(name)
  const offset =
    zone === "Z" || zone === undefined ? 0 : (sign === "-" ? -1 : 1) * (oh * MINUTES_PER_HOUR + om) * MS_PER_MINUTE
  const ms = date.getTime() + Number((fraction ?? "").padEnd(3, "0")) - offset
  if (ms < MIN_TIME_MS || ms > MAX_TIME_MS) throw invalidTime(name)
  return ms
}

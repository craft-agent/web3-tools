import type { JsonValue } from "../errors"
import { parseDecimal } from "./decimal"
import { asAddress } from "./listing.shared"
import { isoExact } from "./read.history"
import type { Direction, LedgerEntry, MoreValue } from "./read.ledger.schema"
import { cutText } from "./text"
import type { LedgerUpdateAnswer } from "./venue.history"
import type { Venue } from "./venue"

/** How each named field of an entry is read from the venue's value. */
const FIELD_KINDS = {
  usdc: "decimal",
  amount: "decimal",
  usdc_value: "decimal",
  fee: "decimal",
  token: "text",
  fee_token: "text",
  from: "address",
  to: "address",
  vault: "address",
  to_perp: "boolean",
  is_deposit: "boolean",
} as const

type NamedField = keyof typeof FIELD_KINDS

/** The fields a spot transfer and a `send` share: the venue's key and the entry's field it is placed in. */
const TRANSFER_FIELDS = {
  token: "token",
  amount: "amount",
  usdcValue: "usdc_value",
  user: "from",
  destination: "to",
  fee: "fee",
  feeToken: "fee_token",
} as const

const VAULT_FIELDS = { vault: "vault", usdc: "usdc" } as const

/** For each known type of update, which of the venue's fields have a named place. Any other field goes to `more`. */
const NAMED_FIELDS: Readonly<Record<string, Readonly<Record<string, NamedField>>>> = {
  deposit: { usdc: "usdc" },
  withdraw: { usdc: "usdc", fee: "fee" },
  accountClassTransfer: { usdc: "usdc", toPerp: "to_perp" },
  internalTransfer: { usdc: "usdc", user: "from", destination: "to", fee: "fee" },
  subAccountTransfer: { usdc: "usdc", user: "from", destination: "to" },
  spotTransfer: TRANSFER_FIELDS,
  send: TRANSFER_FIELDS,
  cStakingTransfer: { token: "token", amount: "amount", isDeposit: "is_deposit" },
  spotGenesis: { token: "token", amount: "amount" },
  vaultCreate: VAULT_FIELDS,
  vaultDeposit: VAULT_FIELDS,
  vaultDistribution: VAULT_FIELDS,
  vaultWithdraw: { vault: "vault", netWithdrawnUsd: "usdc" },
  vaultLeaderCommission: { user: "from", usdc: "usdc" },
  rewardsClaim: { amount: "amount" },
}

/** How a known type's direction is told: a fixed word, or `parties` from the `from` and `to` addresses. */
const DIRECTIONS_BY_TYPE: Readonly<Record<string, Direction | "parties">> = {
  deposit: "in",
  withdraw: "out",
  accountClassTransfer: "internal",
  internalTransfer: "parties",
  subAccountTransfer: "parties",
  spotTransfer: "parties",
  send: "parties",
  spotGenesis: "in",
  vaultCreate: "out",
  vaultDeposit: "out",
  vaultDistribution: "in",
  vaultWithdraw: "in",
  rewardsClaim: "in",
}

/** The most fields of a delta, and the most items of a list or object, that `more` keeps. */
const MAX_MORE_FIELDS = 20
const MAX_MORE_ITEMS = 20

/** How many levels of lists and objects `more` keeps: a field's list of objects is two, whose values are scalars. */
const MAX_CONTAINER_DEPTH = 2

type Unknowns = Readonly<Record<string, unknown>>

function isRecord(value: unknown): value is Unknowns {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** A counter of what `more` left out. */
type Omitted = { count: number }

/**
 * `value` kept shallow: a scalar as it is (a string cut), a list or an object whose items are kept the same way down to
 * {@link MAX_CONTAINER_DEPTH} levels and {@link MAX_MORE_ITEMS} items. What is deeper or beyond is counted in `omitted`.
 */
function shallow(value: unknown, depth: number, omitted: Omitted): JsonValue | undefined {
  if (typeof value === "string") return cutText(value)
  if (value === null || typeof value === "number" || typeof value === "boolean") return value
  const isList = Array.isArray(value)
  if (depth > MAX_CONTAINER_DEPTH || (!isList && !isRecord(value))) {
    omitted.count += 1
    return undefined
  }
  const items: [string, unknown][] = isList ? value.map((item, index) => [String(index), item]) : Object.entries(value)
  omitted.count += Math.max(0, items.length - MAX_MORE_ITEMS)
  const kept: [string, JsonValue][] = []
  for (const [key, item] of items.slice(0, MAX_MORE_ITEMS)) {
    const inner = shallow(item, depth + 1, omitted)
    if (inner !== undefined) kept.push([cutText(key), inner])
  }
  return isList ? kept.map(([, item]) => item) : Object.fromEntries(kept)
}

/** A liquidation's `liquidatedPositions` as `[{ coin, size }]`: the venue's `szi` is the signed size. */
function positionsOf(value: unknown): unknown {
  if (!Array.isArray(value)) return value
  return value.map((position) =>
    isRecord(position)
      ? Object.fromEntries(Object.entries(position).map(([key, field]) => [key === "szi" ? "size" : key, field]))
      : position,
  )
}

/** The value of the field `field` of an entry from the venue's `value`, or `undefined` when it has no place there. */
function placed(venue: Venue, what: string, field: NamedField, value: unknown): string | boolean | undefined {
  const kind = FIELD_KINDS[field]
  if (value === null || value === undefined) return undefined
  if (kind === "boolean") {
    if (typeof value !== "boolean") throw venue.unexpected(what)
    return value
  }
  if (typeof value !== "string") throw venue.unexpected(what)
  if (kind === "decimal" && parseDecimal(value) === null) throw venue.unexpected(what)
  if (kind === "address") return asAddress(value) ?? undefined
  return kind === "text" ? cutText(value) : value
}

/** Which way the entry moved funds relative to `address`, where its type and its parties decide it. */
function directionOf(type: string, entry: Pick<LedgerEntry, "from" | "to">, address: string): Direction | undefined {
  const rule = Object.hasOwn(DIRECTIONS_BY_TYPE, type) ? DIRECTIONS_BY_TYPE[type] : undefined
  if (rule !== "parties") return rule
  if (entry.from === address) return entry.to === address ? "internal" : "out"
  return entry.to === address ? "in" : undefined
}

/**
 * One update of the ledger as an entry. The fields of a known type are placed by name (decimals, booleans and texts are
 * checked: one of the wrong type is an unexpected answer; an address field that is no address goes to `more`), the
 * direction is told where the type and the parties decide it, and every other field of the delta is kept in `more` as
 * it is, shallow, with what was left out counted: a type this read has never seen comes back whole enough to read.
 */
export function ledgerEntry(venue: Venue, what: string, update: LedgerUpdateAnswer, address: string): LedgerEntry {
  const { type, ...delta } = update.delta
  const names = Object.hasOwn(NAMED_FIELDS, type) ? NAMED_FIELDS[type]! : {}
  const entry: LedgerEntry = {
    time: isoExact(update.time),
    hash: cutText(update.hash),
    type: cutText(type),
    more: {},
    more_omitted: 0,
  }
  const omitted: Omitted = { count: 0 }
  const more: [string, MoreValue][] = []
  for (const [key, value] of Object.entries(delta)) {
    const field = Object.hasOwn(names, key) ? names[key] : undefined
    const place = field === undefined ? undefined : placed(venue, what, field, value)
    if (field !== undefined && place !== undefined) {
      Object.assign(entry, { [field]: place })
    } else if (more.length >= MAX_MORE_FIELDS) {
      omitted.count += 1
    } else {
      const kept = shallow(
        type === "liquidation" && key === "liquidatedPositions" ? positionsOf(value) : value,
        1,
        omitted,
      )
      if (kept !== undefined) more.push([cutText(key), kept as MoreValue])
    }
  }
  entry.more = Object.fromEntries(more)
  const direction = directionOf(type, entry, address)
  if (direction !== undefined) entry.direction = direction
  entry.more_omitted = omitted.count
  return entry
}

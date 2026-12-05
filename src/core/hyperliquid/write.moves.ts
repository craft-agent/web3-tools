import { ToolError } from "../errors"
import { sameIdentifier } from "../ledger/rows"
import type { Ledger, LedgerRow } from "../ledger/store"
import { settleQuietly } from "../write/pipeline"
import { compareDecimals, type Decimal } from "./decimal"
import { ANSWER } from "./listing.shared"
import { findToken, readSpotTokens, USDC_NAME, type SpotToken } from "./listing.tokens"
import { ledgerEntry } from "./read.ledger.entry"
import type { LedgerEntry } from "./read.ledger.schema"
import { decimalOf } from "./venue.decimal"
import { ledgerAnswer, type LedgerUpdateAnswer } from "./venue.history"
import type { Venue } from "./venue"

/** The kinds of ledger row a move leaves, which is what a call's `kind` is: a withdrawal, a send and a transfer. */
export const MOVE_KINDS = ["withdraw", "send", "transfer"] as const

/** One of the {@link MOVE_KINDS}. */
export type MoveKind = (typeof MOVE_KINDS)[number]

/** How long, in milliseconds, after its nonce the venue takes an action: a nonce older than two days is refused. */
export const NONCE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000

/** How many later nonces of a signer the venue must have taken for a nonce that has not been taken to be past taking: it keeps the highest hundred. */
export const LATER_NONCES_LIMIT = 100

const PAST_WINDOW_NOTE = "The move's nonce is past the venue's window for nonces, so it can no longer be taken."
const LATER_NONCES_NOTE =
  "The venue has taken a hundred later nonces of this wallet, so the move can no longer be taken."
const TAKEN_NOTE = "Its nonce was taken by a later move of this wallet, so it was never taken."

/**
 * The delta types of the venue's ledger that carry the nonce of the action that made them, by the kind of move: a
 * withdrawal's `withdraw`, and a `spotSend`'s `spotTransfer` and a `sendAsset`'s `send`. An `usdSend` shows as an
 * `internalTransfer` and a transfer as an `accountClassTransfer`, which carry no nonce (see `isMove`), so no entry of
 * the ledger can be told for a transfer and none is looked for.
 */
const NONCE_DELTA_TYPES: Readonly<Record<MoveKind, readonly string[]>> = {
  withdraw: ["withdraw"],
  send: ["spotTransfer", "send"],
  transfer: [],
}

/** The kind of move a row records; `undefined` for a row of any other kind. */
function moveKindOf(row: Pick<LedgerRow, "kind">): MoveKind | undefined {
  return MOVE_KINDS.find((kind) => kind === row.kind)
}

/** Whether `row` is a move's row. */
export function isMoveRow(row: Pick<LedgerRow, "kind">): boolean {
  return moveKindOf(row) !== undefined
}

/** The amount a row records, in the token's smallest unit, as the exact decimal it stands for. */
function amountOf(row: LedgerRow, token: SpotToken): Decimal {
  return { units: BigInt(row.amount), scale: token.weiDecimals }
}

function isAmount(figure: string | undefined, expected: Decimal): boolean {
  return figure !== undefined && compareDecimals(decimalOf(figure), expected) === 0
}

/**
 * Whether `entry`, a line of the account's own ledger at the venue, is the move `row` records. It is found by its
 * nonce and by nothing else: an entry whose `nonce` (kept in `more`, as the schema has no field for it) is the row's,
 * of a delta type that fits the row's kind (see {@link NONCE_DELTA_TYPES}), with the amount equal as a second check
 * (`usdc` of a `withdraw`, `amount` of a `spotTransfer` and a `send`) and, for a send, made by the row's sender. An
 * entry with no nonce never matches, however well its amount and parties agree: another client's later move of the
 * same wallet to the same recipient looks just so.
 */
function isMove(entry: LedgerEntry, row: LedgerRow, kind: MoveKind, token: SpotToken): boolean {
  if (!NONCE_DELTA_TYPES[kind].includes(entry.type) || entry.more.nonce !== Number(row.nonce)) return false
  if (kind === "send" && entry.from?.toLowerCase() !== row.sender.toLowerCase()) return false
  return isAmount(kind === "withdraw" ? entry.usdc : entry.amount, amountOf(row, token))
}

/**
 * Whether the account's own ledger at the venue holds the move `row` records: one request from the row's nonce, and
 * the entries booked at or after it are matched as {@link isMove} says. A read that fails is thrown.
 */
async function isInVenueLedger(venue: Venue, row: LedgerRow, kind: MoveKind, token: SpotToken): Promise<boolean> {
  const nonce = Number(row.nonce)
  const updates: LedgerUpdateAnswer[] = await venue.info(
    { type: "userNonFundingLedgerUpdates", user: row.sender.toLowerCase(), startTime: nonce },
    ledgerAnswer,
    ANSWER.ledger,
  )
  return updates.some(
    (update) => update.time >= nonce && isMove(ledgerEntry(venue, ANSWER.ledger, update, row.sender), row, kind, token),
  )
}

/** How many rows of `sender` on `chain` the venue took after `nonce`: their nonces are higher and their outcome is `confirmed`. */
function takenAfter(ledger: Ledger, chain: string, sender: string, nonce: number): number {
  return ledger.rows.filter(
    (row) =>
      row.family === "hyperliquid" &&
      row.chain === chain &&
      sameIdentifier(row.family, row.sender, sender) &&
      row.outcome === "confirmed" &&
      row.nonce !== null &&
      Number(row.nonce) > nonce,
  ).length
}

/**
 * Settles, oldest first, each open move row of `sender` on `chain` as far as it can be told, and returns the nonce the
 * next move is signed with, which is the lowest of the rows that stay open (`undefined` when none does):
 *
 * 1. Past {@link NONCE_WINDOW_MS} after its nonce, the row can no longer be taken: `rejected`.
 * 2. With {@link LATER_NONCES_LIMIT} later nonces of the sender taken (confirmed rows of any kind), it can no longer be
 *    taken either: `rejected`.
 * 3. Found in the account's own ledger at the venue by its nonce (see `isMove`): `confirmed`. A transfer's row is not
 *    looked for, since the venue's entry for it carries no nonce.
 * 4. Otherwise it stays `unknown`, and the nonce takeover is what keeps at most one of the two moves from being taken.
 *
 * A read that fails is thrown, after the rows already settled. Rows of other kinds are left as they are.
 */
export async function resolveHeldMoves(
  ledger: Ledger,
  venue: Venue,
  chain: string,
  sender: string,
): Promise<number | undefined> {
  let takeOver: number | undefined
  let tokens: Promise<SpotToken[]> | undefined
  for (const row of ledger.open("hyperliquid", chain, sender)) {
    const kind = moveKindOf(row)
    if (kind === undefined) continue
    if (row.nonce === null) {
      throw new ToolError("internal_error", `The ledger row ${row.id} is a ${row.kind} with no nonce.`)
    }
    const nonce = Number(row.nonce)
    if (venue.now() > nonce + NONCE_WINDOW_MS) {
      await ledger.settle(row.id, { outcome: "rejected", note: PAST_WINDOW_NOTE })
      continue
    }
    if (takenAfter(ledger, chain, sender, nonce) >= LATER_NONCES_LIMIT) {
      await ledger.settle(row.id, { outcome: "rejected", note: LATER_NONCES_NOTE })
      continue
    }
    if (NONCE_DELTA_TYPES[kind].length > 0) {
      tokens ??= readSpotTokens(venue)
      const token = findToken(await tokens, row.token === USDC_NAME ? undefined : (row.token ?? undefined))
      if (token === undefined) throw venue.unexpected(ANSWER.tokens)
      if (await isInVenueLedger(venue, row, kind, token)) {
        await ledger.settle(row.id, { outcome: "confirmed" })
        continue
      }
    }
    takeOver = Math.min(takeOver ?? nonce, nonce)
  }
  return takeOver
}

/**
 * Settles `rejected` every other open move row of the same sender and network with `taken`'s nonce, once the venue has
 * taken `taken`: the venue takes a nonce once, so those were never taken. Changes nothing when a row cannot be written:
 * the next move finds it open and looks it up again.
 */
export async function settleSuperseded(ledger: Ledger, taken: LedgerRow): Promise<void> {
  for (const row of ledger.open(taken.family, taken.chain, taken.sender)) {
    if (row.id === taken.id || !isMoveRow(row) || row.nonce !== taken.nonce) continue
    await settleQuietly(ledger, row.id, { outcome: "rejected", note: TAKEN_NOTE })
  }
}

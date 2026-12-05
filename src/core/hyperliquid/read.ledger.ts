import { parseEvmAddress } from "../evm/address"
import { decodeHistoryCursor } from "./cursor"
import { formatExact, sum } from "./decimal"
import { ANSWER } from "./listing.shared"
import { historyFields, historyWindow, readForward } from "./read.history"
import { SUMMARY_LIST_CAP } from "./read.history.schema"
import { ledgerEntry } from "./read.ledger.entry"
import { LEDGER_DEFAULT_LIMIT, type LedgerEntry, type LedgerResult } from "./read.ledger.schema"
import { byText, capped } from "./read.sort"
import { DAY_MS } from "./read.window"
import { decimalOf } from "./venue.decimal"
import { ledgerAnswer, type LedgerUpdateAnswer } from "./venue.history"
import type { Venue } from "./venue"

/** How many days the window covers before its end when the call gives no `start`. */
const DEFAULT_WINDOW_DAYS = 30

/** The arguments `ledger` takes besides the network, as the tool checked their shapes. */
export type LedgerParams = { address: string; start?: string; end?: string; limit?: number; cursor?: string }

const NOTE =
  "This is what moved the account's funds outside trading, as the venue books it, and a lead, not an account statement. Fills and funding are read by `fills` and `payments`; staking rewards, vault equity and sub-accounts' own ledgers are not read. An update of a type this read does not know is returned with its fields in `more`."

/** The types of the page's entries with their counts, the most first (a tie by name), at most {@link SUMMARY_LIST_CAP}. */
function byType(entries: readonly LedgerEntry[]) {
  const counts = new Map<string, number>()
  for (const { type } of entries) counts.set(type, (counts.get(type) ?? 0) + 1)
  const ordered = [...counts]
    .map(([type, count]) => ({ type, entries: count }))
    .sort((a, b) => b.entries - a.entries || byText(a.type, b.type))
  return capped(ordered, SUMMARY_LIST_CAP)
}

/** The `usdc` of the entries that moved `direction`, summed exactly. */
function usdcMoved(entries: readonly LedgerEntry[], direction: "in" | "out"): string {
  return formatExact(
    sum(
      entries.flatMap((entry) =>
        entry.direction === direction && entry.usdc !== undefined ? [decimalOf(entry.usdc)] : [],
      ),
    ),
  )
}

function summaryOf(entries: readonly LedgerEntry[]): LedgerResult["summary"] {
  if (entries.length === 0) return null
  const types = byType(entries)
  return {
    entries: entries.length,
    by_type: types.shown,
    by_type_omitted: types.omitted,
    usdc_in: usdcMoved(entries, "in"),
    usdc_out: usdcMoved(entries, "out"),
  }
}

/**
 * What moved an address's funds outside trading (deposits, withdrawals, transfers, liquidations, vault and staking
 * updates and whatever the venue adds), from `userNonFundingLedgerUpdates`, paged forward and oldest first
 * ({@link readForward}): `limit` entries (50 by default) of the window, `start` (30 days before `end` by default) to
 * `end` (now by default). Each entry names the fields of its type and keeps every other field in `more`, shallow
 * ({@link ledgerEntry}); a type the read has never seen is returned, never dropped. Nothing relies on the number of
 * updates the venue answers with. The `note` says what the ledger is not.
 */
export async function readLedger(venue: Venue, params: LedgerParams): Promise<LedgerResult> {
  const network = venue.network.key
  const address = parseEvmAddress(params.address)
  const user = address.toLowerCase()
  const cursor =
    params.cursor === undefined
      ? null
      : decodeHistoryCursor(params.cursor, { method: "ledger", network, address: user })
  const window = historyWindow(params, cursor, DEFAULT_WINDOW_DAYS * DAY_MS, venue.now())
  const page = await readForward<LedgerUpdateAnswer>({
    venue,
    what: ANSWER.ledger,
    window,
    cursor,
    limit: params.limit ?? LEDGER_DEFAULT_LIMIT,
    belongs: { method: "ledger", network, address: user, coin: null, aggregate: false },
    fetch: (bounds) =>
      venue.info(
        { type: "userNonFundingLedgerUpdates", user, startTime: bounds.from, endTime: bounds.to },
        ledgerAnswer,
        ANSWER.ledger,
      ),
  })
  const entries = page.rows.map((update) => ledgerEntry(venue, ANSWER.ledger, update, address))
  return {
    network,
    address,
    ...historyFields(window, page.rows, page.nextCursor),
    entries,
    summary: summaryOf(entries),
    note: NOTE,
  }
}

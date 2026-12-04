import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { MAX_BUILDER_DEXS } from "./read.account.schema"
import { DEFAULT_LEVELS, MAX_LEVELS, MAX_SIG_FIGS, MIN_SIG_FIGS } from "./read.book"
import { INTERVALS } from "./read.candles.window"
import { LEDGER_DEFAULT_LIMIT, LEDGER_MAX_LIMIT } from "./read.ledger.schema"
import { ORDERS_DEFAULT_LIMIT, ORDERS_MAX_LIMIT } from "./read.orders.schema"
import { PERIODS } from "./read.performance.schema"
import { REVIEW_LOOKBACK_DAYS } from "./read.review.schema"
import { DEFAULT_LIMIT, DEFAULT_SORT, MAX_LIMIT, SORTS } from "./read.sort"
import { SPOT_SORTS } from "./read.spots.schema"
import { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "./read.window"

/** The methods of `web3_hyperliquid_read`, in the order the tool lists them. */
export const METHODS = [
  "dexs",
  "markets",
  "spots",
  "book",
  "candles",
  "funding",
  "account",
  "orders",
  "fills",
  "payments",
  "ledger",
  "performance",
  "review",
] as const

/** One of the {@link METHODS}. */
export type Method = (typeof METHODS)[number]

/** Every field a method may take besides `method`. */
export const METHOD_FIELDS = [
  "network",
  "dex",
  "coin",
  "quote",
  "sort",
  "limit",
  "levels",
  "sig_figs",
  "interval",
  "start",
  "end",
  "cursor",
  "address",
  "order",
  "history",
  "aggregate",
  "period",
] as const

/** One of the {@link METHOD_FIELDS}. */
export type MethodField = (typeof METHOD_FIELDS)[number]

/** The fields each method takes besides `method`; a field of another method is refused. */
export const METHOD_KEYS: Readonly<Record<Method, readonly MethodField[]>> = {
  dexs: ["network"],
  markets: ["network", "dex", "coin", "sort", "limit"],
  spots: ["network", "coin", "quote", "sort", "limit"],
  book: ["network", "dex", "coin", "levels", "sig_figs"],
  candles: ["network", "dex", "coin", "interval", "start", "end", "limit", "cursor"],
  funding: ["network", "dex", "coin", "start", "end", "limit", "cursor"],
  account: ["network", "address", "dex"],
  orders: ["network", "address", "dex", "order", "history", "limit"],
  fills: ["network", "address", "dex", "coin", "start", "end", "limit", "aggregate", "cursor"],
  payments: ["network", "address", "dex", "coin", "start", "end", "limit", "cursor"],
  ledger: ["network", "address", "start", "end", "limit", "cursor"],
  performance: ["network", "address", "period"],
  review: ["network", "address", "dex", "coin", "start", "end"],
}

/** The most a `limit` may ask for in each method that takes one; the schema allows the largest, each method its own. */
export const LIMIT_MAX: Readonly<Partial<Record<Method, number>>> = {
  markets: MAX_LIMIT,
  spots: MAX_LIMIT,
  candles: PAGE_MAX_LIMIT,
  funding: PAGE_MAX_LIMIT,
  orders: ORDERS_MAX_LIMIT,
  fills: PAGE_MAX_LIMIT,
  payments: PAGE_MAX_LIMIT,
  ledger: LEDGER_MAX_LIMIT,
}

/** The arguments of `web3_hyperliquid_read`: every field of every method, optional where a method may leave it out. */
export const input = z.object({
  method: z
    .enum(METHODS)
    .describe(
      '"dexs" lists the venue\'s perp dexs (its own and the builders\') with their deployers, collateral tokens and market counts. "markets" lists the perp markets of one dex with their prices, volumes, open interest and funding. "spots" lists the spot pairs with their tokens and figures. "book" reads one market\'s order book. "candles" reads a page of one market\'s candles. "funding" reads a page of one perp\'s hourly funding history. "account" reads one address\'s role, fee rates, spot balances and perp state. "orders" reads one address\'s open orders, one order by its id, or its order history (a row for each status an order reached). "fills" reads one address\'s fills, the newest or a window of them. "payments" reads the funding one address paid and received. "ledger" reads what moved one address\'s funds outside trading (deposits, withdrawals, transfers, liquidations). "performance" reads one address\'s account value and PnL over the venue\'s periods. "review" sums what one address did over a window (fills, fees by token, closed PnL and the funding it paid and received, by market); it adds no finding and converts nothing between tokens.',
    ),
  network: z
    .enum(HYPERLIQUID_NETWORK_KEYS)
    .describe(
      "Every method: the venue's network, by its key; there is no default. A testnet's figures say nothing about mainnet.",
    ),
  dex: z
    .string()
    .min(1)
    .optional()
    .describe(
      `markets, book, candles, funding: a builder dex's name (\`xyz\`), exactly as method dexs lists it; left out, the venue's own dex. With a bare \`coin\` it makes \`<dex>:<COIN>\`. account: read the perp state of only this builder dex beside the venue's own; left out, the builder dexs are read up to ${MAX_BUILDER_DEXS} a call. orders: the builder dex whose open orders are read; left out, the venue's own dex's (which hold the spot orders). Not with \`order\` or \`history\`. fills, payments, review: only to name a \`coin\` (a bare \`coin\` with it makes \`<dex>:<COIN>\`); not without \`coin\`.`,
    ),
  coin: z
    .string()
    .min(1)
    .optional()
    .describe(
      "markets: one perp market, named as the venue names it (`BTC`, `xyz:GOLD`, or `GOLD` with `dex`); a delisted one is returned too. spots: one pair, `BASE/QUOTE` by its tokens' exact names, case included (`PURR/USDC`), or `@N` by its index (`@0` is the pair the venue calls PURR/USDC); a bare ticker is refused with candidates. Takes no sort, limit or quote. book, candles: required; a perp named as for markets or a spot pair named as for spots (with no `dex`). funding: required; a perp named as for markets. fills: optional; keep only the fills of this market, a perp named as for markets or a spot pair named as for spots. payments: optional; keep only the payments of this perp, named as for markets (a spot pair is refused). review: optional; review only this market, a perp named as for markets or a spot pair named as for spots (a spot pair has no funding).",
    ),
  quote: z
    .string()
    .min(1)
    .optional()
    .describe(
      "spots: keep the pairs whose quote token is named exactly this (`USDC`); a name alone identifies no token.",
    ),
  sort: z
    .enum(SORTS)
    .optional()
    .describe(
      `markets: ${SORTS.join(", ")} (default ${DEFAULT_SORT}); volume is the notional 24h volume, open_interest the open interest times mark, funding and change the largest absolute value first, name A to Z. spots: ${SPOT_SORTS.join(", ")} (default ${DEFAULT_SORT}); open_interest and funding are refused.`,
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(PAGE_MAX_LIMIT)
    .optional()
    .describe(
      `markets, spots: the most entries listed (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}); the rest is counted as omitted. candles, funding: the most rows a page holds (default ${PAGE_DEFAULT_LIMIT}, at most ${PAGE_MAX_LIMIT}); \`next_cursor\` continues with the rows before it. orders: the most open orders or history rows listed (default ${ORDERS_DEFAULT_LIMIT}, at most ${ORDERS_MAX_LIMIT}); the rest is counted as omitted. Not with \`order\`. fills, payments: the most rows a page holds (default ${PAGE_DEFAULT_LIMIT}, at most ${PAGE_MAX_LIMIT}); \`next_cursor\` continues with the rows after it. ledger: the most entries a page holds (default ${LEDGER_DEFAULT_LIMIT}, at most ${LEDGER_MAX_LIMIT}); \`next_cursor\` continues with the entries after it.`,
    ),
  levels: z
    .number()
    .int()
    .min(1)
    .max(MAX_LEVELS)
    .optional()
    .describe(
      `book: the most price levels shown on each side (default ${DEFAULT_LEVELS}, at most ${MAX_LEVELS}, which is all the venue gives); the rest is counted as omitted.`,
    ),
  sig_figs: z
    .number()
    .int()
    .min(MIN_SIG_FIGS)
    .max(MAX_SIG_FIGS)
    .optional()
    .describe(
      `book: merge price levels to this many significant figures (${MIN_SIG_FIGS} to ${MAX_SIG_FIGS}) to see deeper into the book; left out, levels have the venue's full precision.`,
    ),
  interval: z
    .enum(INTERVALS)
    .optional()
    .describe(`candles: the length of a candle, one of ${INTERVALS.join(", ")} (\`1M\` is a month); required.`),
  start: z
    .string()
    .min(1)
    .optional()
    .describe(
      `candles, funding: where the window starts, an ISO 8601 date (\`2026-12-01\`, midnight UTC) or date-time with a zone (\`2026-12-01T06:30:00Z\`, \`2026-12-01T15:30:00+09:00\`); never a bare number. Left out, the window is one page before \`end\`. fills, payments, ledger: the same form, to the millisecond if you like; the window reads forward from here, oldest first. Left out: fills reads the newest fills instead of a window; payments, 24 hours before \`end\`; ledger, 30 days before \`end\`. review: the same form; left out, ${REVIEW_LOOKBACK_DAYS} days before \`end\`.`,
    ),
  end: z
    .string()
    .min(1)
    .optional()
    .describe(
      "candles, funding: where the window ends, in the form of `start`; left out, now. Not with `cursor`, which holds it. fills (only with `start`), payments, ledger, review: the same; both ends of a window are inclusive.",
    ),
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe(
      "candles, funding: the `next_cursor` of the last result, to read the page before it; pass it with the same arguments, `end` left out. One made for another method, network, coin, interval or window is refused. fills (a window), payments, ledger: the `next_cursor` of the last result, to read the page after it, with the same arguments and no `end`; one made for another method, network, address, coin, `aggregate` or window is refused.",
    ),
  address: z
    .string()
    .min(1)
    .optional()
    .describe(
      "account, orders: required; the account's EVM address, `0x` and 40 hex digits. All lower or all upper case is taken as it is; mixed case must carry its EIP-55 checksum. Returned in EIP-55 form. An address the venue has never seen, and an agent wallet's, read as empty, not as an error. fills, payments, ledger, performance, review: required, the same.",
    ),
  order: z
    .string()
    .min(1)
    .optional()
    .describe(
      "orders: read this one order: the digits of its order id, or `0x` and 32 hex digits of its client order id. The venue drops ended orders after a while, so an order it no longer knows reads as not found. Not with `dex`, `limit` or `history`.",
    ),
  history: z
    .boolean()
    .optional()
    .describe(
      "orders: read the order history instead of the open orders: the venue's newest rows, one for each status an order reached (so an order appears once per status, and the newest row of an `oid` is where it stands). Not with `dex` or `order`.",
    ),
  aggregate: z
    .boolean()
    .optional()
    .describe(
      "fills: ask the venue to merge the partial fills of one crossing order into one fill (it merges those booked at one time); left out, the fills as they were done.",
    ),
  period: z
    .enum(PERIODS)
    .optional()
    .describe(
      `performance: read only this period and its history (one of ${PERIODS.join(", ")}; the perp_ ones cover perps only); left out, a summary of every period.`,
    ),
})

/** The arguments of a call, as the tool checked their shapes. */
export type Args = z.output<typeof input>

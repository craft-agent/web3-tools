import type { FakeHttpAnswer } from "../http/testing"
import type { FakeAccount } from "./testing.account"
import { isFakeInterval } from "./testing.market"
import type { FakeNetworkState } from "./testing.state"

/** How the venue answers a name it does not know (an unknown coin or dex): HTTP 500 with the body `null`. */
export const UNKNOWN_NAME: FakeHttpAnswer = { status: 500, body: null }

/** How the venue answers a request whose fields have the wrong types or values it cannot read: HTTP 422 with a text. */
const UNREADABLE: FakeHttpAnswer = {
  status: 422,
  body: "Failed to deserialize the JSON body into the target type: invalid field.",
}

/** The significant figures a book may be merged to. */
const MIN_SIG_FIGS = 2
const MAX_SIG_FIGS = 5

/** How the fake answers one `type` of the info endpoint. */
export type FakeInfoHandler = {
  /** The fields the request must carry besides `type`; without one the venue answers 422. */
  readonly required?: readonly string[]
  /**
   * The answer from one network's state, the request's body and the fake's clock in milliseconds; `UNKNOWN_NAME` for a
   * name that state does not hold.
   */
  readonly answer: (state: FakeNetworkState, body: Readonly<Record<string, unknown>>, now: number) => FakeHttpAnswer
}

/** What a coin is on a network: a perp (delisted or not), a spot pair, or nothing the state holds. */
function coinKind(state: FakeNetworkState, coin: string): "perp" | "delisted" | "spot" | undefined {
  for (const dex of state.dexs) {
    const market = dex.markets.find((entry) => entry.name === coin)
    if (market) return market.isDelisted === true ? "delisted" : "perp"
  }
  return state.pairs.some((pair) => pair.name === coin) ? "spot" : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isSigFigs(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (Number.isInteger(value) && (value as number) >= MIN_SIG_FIGS && (value as number) <= MAX_SIG_FIGS)
  )
}

/** `l2Book`: a book for a coin the state holds, empty for a delisted market; `nSigFigs` outside 2 to 5 and an unknown coin are 500 with `null`. */
function answerBook(state: FakeNetworkState, body: Readonly<Record<string, unknown>>, now: number): FakeHttpAnswer {
  if (typeof body.coin !== "string") return UNREADABLE
  const kind = coinKind(state, body.coin)
  if (kind === undefined || !isSigFigs(body.nSigFigs)) return UNKNOWN_NAME
  return { json: state.market.l2Book(body.coin, now, kind === "delisted") }
}

/** `candleSnapshot`: 422 for an interval the fake does not serve, 500 with `null` for an unknown coin or a start after the end. */
function answerCandles(state: FakeNetworkState, body: Readonly<Record<string, unknown>>, now: number): FakeHttpAnswer {
  const req = body.req
  if (!isRecord(req) || typeof req.coin !== "string" || typeof req.interval !== "string") return UNREADABLE
  if (typeof req.startTime !== "number" || typeof req.endTime !== "number" || !isFakeInterval(req.interval)) {
    return UNREADABLE
  }
  if (coinKind(state, req.coin) === undefined || req.startTime > req.endTime) return UNKNOWN_NAME
  return { json: state.market.candles(req.coin, req.interval, req.startTime, req.endTime, now) }
}

/** `fundingHistory`: 500 with `null` for a spot pair, an unknown coin or a start after the end. */
function answerFunding(state: FakeNetworkState, body: Readonly<Record<string, unknown>>, now: number): FakeHttpAnswer {
  const { coin, startTime, endTime = now } = body
  if (typeof coin !== "string" || typeof startTime !== "number" || typeof endTime !== "number") return UNREADABLE
  const kind = coinKind(state, coin)
  if (kind === undefined || kind === "spot" || startTime > endTime) return UNKNOWN_NAME
  return { json: state.market.funding(coin, startTime, endTime, now) }
}

/** `0x` and 40 hex digits: an address the venue reads. */
const ADDRESS_SHAPE = /^0x[0-9a-fA-F]{40}$/

/** `0x` and 32 hex digits: a client order id. */
const CLOID_SHAPE = /^0x[0-9a-fA-F]{32}$/

/** What an account request's answer is made from: the account, the body, the network's state and the clock. */
type AccountRead = (
  account: FakeAccount,
  body: Readonly<Record<string, unknown>>,
  state: FakeNetworkState,
  now: number,
) => FakeHttpAnswer

/** A handler for a request about one address: a `user` that is not an address is 422, an address nothing set up is one the venue has never seen. */
function accountHandler(read: AccountRead, required: readonly string[] = []): FakeInfoHandler {
  return {
    required: ["user", ...required],
    answer: (state, body, now) =>
      typeof body.user === "string" && ADDRESS_SHAPE.test(body.user)
        ? read(state.accounts.read(body.user), body, state, now)
        : UNREADABLE,
  }
}

/** The answer for a `dex` that is not a name, or names no dex the state holds; `undefined` when the request's dex is fine. */
function dexProblem(state: FakeNetworkState, body: Readonly<Record<string, unknown>>): FakeHttpAnswer | undefined {
  if (body.dex === undefined) return undefined
  if (typeof body.dex !== "string") return UNREADABLE
  return state.dexs.some((dex) => dex.name === body.dex) ? undefined : UNKNOWN_NAME
}

/** The dex a request names: its name, `null` for the venue's own dex. */
function dexNamed(body: Readonly<Record<string, unknown>>): string | null {
  return typeof body.dex === "string" ? body.dex : null
}

/** `orderStatus`: an order id (a whole number) or a client order id (`0x` and 32 hex digits); anything else is 422. */
function answerOrderStatus(account: FakeAccount, body: Readonly<Record<string, unknown>>): FakeHttpAnswer {
  const { oid } = body
  const isId = typeof oid === "number" ? Number.isSafeInteger(oid) : typeof oid === "string" && CLOID_SHAPE.test(oid)
  return isId ? { json: account.orderStatusAnswer(oid as number | string) } : UNREADABLE
}

/** `activeAssetData`: the leverage on a coin the state holds; a coin that is no string is 422, an unknown one 500 with `null`. */
function answerActiveAsset(
  account: FakeAccount,
  body: Readonly<Record<string, unknown>>,
  state: FakeNetworkState,
): FakeHttpAnswer {
  const { coin } = body
  if (typeof coin !== "string") return UNREADABLE
  return coinKind(state, coin) === undefined ? UNKNOWN_NAME : { json: account.activeAssetAnswer(coin) }
}

/** `aggregateByTime` of a fills request: whether it is on; `null` when it is given and is no boolean. */
function aggregateFlag(body: Readonly<Record<string, unknown>>): boolean | null {
  const { aggregateByTime } = body
  if (aggregateByTime === undefined) return false
  return typeof aggregateByTime === "boolean" ? aggregateByTime : null
}

/** The window a history request names, both inclusive (an `endTime` left out is no end); `null` when a time is no whole number. */
function requestedWindow(body: Readonly<Record<string, unknown>>): { start: number; end: number } | null {
  const { startTime, endTime = Number.MAX_SAFE_INTEGER } = body
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime)) return null
  return { start: startTime as number, end: endTime as number }
}

/** `userFills`: the newest fills, newest first; `aggregateByTime` that is no boolean is 422. */
function answerNewestFills(account: FakeAccount, body: Readonly<Record<string, unknown>>): FakeHttpAnswer {
  const aggregate = aggregateFlag(body)
  return aggregate === null ? UNREADABLE : { json: account.fillsAnswer(aggregate) }
}

/** `userFillsByTime`: the fills of a window, oldest first. */
function answerFillsByTime(account: FakeAccount, body: Readonly<Record<string, unknown>>): FakeHttpAnswer {
  const aggregate = aggregateFlag(body)
  const window = requestedWindow(body)
  return aggregate === null || window === null
    ? UNREADABLE
    : { json: account.fillsByTimeAnswer(window.start, window.end, aggregate) }
}

/** A handler for a request about one address's rows of a window, which `rows` reads from the account. */
function windowHandler(rows: (account: FakeAccount, start: number, end: number) => unknown[]): FakeInfoHandler {
  return accountHandler(
    (account, body) => {
      const window = requestedWindow(body)
      return window === null ? UNREADABLE : { json: rows(account, window.start, window.end) }
    },
    ["startTime"],
  )
}

/**
 * The request types the fake answers, by `type`. A layer that reads another type adds its entry here, with the
 * state it answers from in `testing.state.ts`; a type not listed is the venue's 422.
 */
export const INFO_HANDLERS: Readonly<Record<string, FakeInfoHandler>> = {
  perpDexs: { answer: (state) => ({ json: state.perpDexs() }) },
  allPerpMetas: { answer: (state) => ({ json: state.allPerpMetas() }) },
  spotMeta: { answer: (state) => ({ json: state.spotMeta() }) },
  metaAndAssetCtxs: {
    answer: (state, body) => {
      const dex = body.dex === undefined ? null : body.dex
      const answer = typeof dex === "string" || dex === null ? state.metaAndAssetCtxs(dex) : undefined
      return answer === undefined ? UNKNOWN_NAME : { json: answer }
    },
  },
  spotMetaAndAssetCtxs: { answer: (state) => ({ json: state.spotMetaAndAssetCtxs() }) },
  l2Book: { required: ["coin"], answer: answerBook },
  candleSnapshot: { required: ["req"], answer: answerCandles },
  fundingHistory: { required: ["coin", "startTime"], answer: answerFunding },
  userRole: accountHandler((account) => ({ json: account.roleAnswer() })),
  userAbstraction: accountHandler((account) => ({ json: account.modeAnswer() })),
  userFees: accountHandler((account, _body, _state, now) => ({ json: account.feesAnswer(now) })),
  spotClearinghouseState: accountHandler((account) => ({ json: account.spotAnswer() })),
  clearinghouseState: accountHandler(
    (account, body, state, now) => dexProblem(state, body) ?? { json: account.perpAnswer(dexNamed(body), now) },
  ),
  frontendOpenOrders: accountHandler(
    (account, body, state) => dexProblem(state, body) ?? { json: account.openOrdersAnswer(dexNamed(body)) },
  ),
  historicalOrders: accountHandler((account) => ({ json: account.historyAnswer() })),
  orderStatus: accountHandler(answerOrderStatus, ["oid"]),
  activeAssetData: accountHandler(answerActiveAsset, ["coin"]),
  userFills: accountHandler(answerNewestFills),
  userFillsByTime: accountHandler(answerFillsByTime, ["startTime", "endTime"]),
  userFunding: windowHandler((account, start, end) => account.paymentsAnswer(start, end)),
  userNonFundingLedgerUpdates: windowHandler((account, start, end) => account.ledgerAnswer(start, end)),
  portfolio: accountHandler((account) => ({ json: account.portfolioAnswer() })),
}

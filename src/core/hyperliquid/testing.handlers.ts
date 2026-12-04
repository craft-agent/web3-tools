import type { FakeHttpAnswer } from "../http/testing"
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
}

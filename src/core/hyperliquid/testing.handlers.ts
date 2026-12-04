import type { FakeHttpAnswer } from "../http/testing"
import type { FakeNetworkState } from "./testing.state"

/** How the venue answers a name it does not know (an unknown coin or dex): HTTP 500 with the body `null`. */
export const UNKNOWN_NAME: FakeHttpAnswer = { status: 500, body: null }

/** How the fake answers one `type` of the info endpoint. */
export type FakeInfoHandler = {
  /** The fields the request must carry besides `type`; without one the venue answers 422. */
  readonly required?: readonly string[]
  /** The answer from one network's state and the request's body; `UNKNOWN_NAME` for a name that state does not hold. */
  readonly answer: (state: FakeNetworkState, body: Readonly<Record<string, unknown>>) => FakeHttpAnswer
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
}

import { z } from "zod"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { isToolError } from "../errors"
import type { FakeHttpAnswer } from "../http/testing"
import type { WireAction } from "./action"
import { l1ActionHash, l1Digest } from "./action.prepare"
import { userSignedAction } from "./action.user"
import { perpAssetId, spotAssetId } from "./assets"
import { recoverVenueSigner } from "./signature"
import { applyMove, type FakeWithdrawal } from "./testing.exchange.apply"
import { changeLeverage, isLeverageChange, readLeverageChange } from "./testing.exchange.leverage"
import { isMoveAction, readMove, type PostedMove } from "./testing.exchange.move"
import { modifyOrders, readModifies } from "./testing.exchange.modify"
import { placeOrders, readOrders } from "./testing.exchange.order"
import { placePositionTpsl } from "./testing.exchange.reduce"
import type { FakeOpenOrder } from "./testing.orders"
import type { FakeNetworkState } from "./testing.state"
import { typedDigest } from "./typed"

/** The path the venue takes a signed action at. */
export const EXCHANGE_PATH = "/exchange"

/** What the venue says of a cancel that finds no open order: it was never placed, is canceled already, or is filled. */
export const NO_SUCH_ORDER = "Order was never placed, already canceled, or filled."

/**
 * How an exchange request goes wrong instead of being served, for a test to inject: an HTTP status or a body
 * (`{ status: 429 }`, `{ status: 200, body: "not json" }`) or a JSON answer (`{ json }`) in place of the venue's, or
 * `"timeout"`, none of which applies the action; `{ applied }`, which applies the action and then gives that answer;
 * `"lost"`, which applies it and then fails the connection; `"dropped"`, which fails the connection before anything
 * is applied.
 */
export type FakeExchangeFault = FakeHttpAnswer | "lost" | "dropped" | { applied: Exclude<FakeHttpAnswer, "timeout"> }

/** What the fake's exchange gives `fetch`: an answer, or the connection failing. */
export type FakeExchangeAnswer = FakeHttpAnswer | "failed"

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** The nonces the venue takes lie strictly between this long before its clock and this long after it. */
const NONCE_PAST_MS = 2 * MS_PER_DAY
const NONCE_FUTURE_MS = MS_PER_DAY

const UNREADABLE: FakeHttpAnswer = {
  status: 422,
  body: "Failed to deserialize the JSON body into the target type: invalid field.",
}

const BODY = z.looseObject({
  action: z.record(z.string(), z.unknown()).refine((action) => typeof action.type === "string"),
  nonce: z.number().int(),
  signature: z.looseObject({
    r: z.string(),
    s: z.string(),
    v: z.union([z.literal(27), z.literal(28)]),
  }),
  vaultAddress: z.string().nullable().optional(),
  expiresAfter: z.number().int().nullable().optional(),
})

const CANCEL = z.looseObject({ cancels: z.array(z.looseObject({ a: z.number().int(), o: z.number().int() })) })

const CANCEL_BY_CLOID = z.looseObject({
  cancels: z.array(z.looseObject({ asset: z.number().int(), cloid: z.string() })),
})

/** One cancel of an action: the asset, and the order by its id or its client order id. */
type Cancel = { asset: number } & ({ oid: number } | { cloid: string })

function refusal(response: string): FakeHttpAnswer {
  return { json: { status: "err", response } }
}

/** The cancels an action asks for; `"other"` for an action of any other kind, `"unreadable"` for a cancel the venue cannot read. */
function cancelsOf(action: Record<string, unknown>): Cancel[] | "other" | "unreadable" {
  if (action.type === "cancel") {
    const parsed = CANCEL.safeParse(action)
    return parsed.success ? parsed.data.cancels.map(({ a, o }) => ({ asset: a, oid: o })) : "unreadable"
  }
  if (action.type === "cancelByCloid") {
    const parsed = CANCEL_BY_CLOID.safeParse(action)
    return parsed.success ? parsed.data.cancels.map(({ asset, cloid }) => ({ asset, cloid })) : "unreadable"
  }
  return "other"
}

/** The asset id the venue gives the market or the spot pair `coin` names on this network; `undefined` for a name it does not list. */
function assetIdOf(state: FakeNetworkState, coin: string): number | undefined {
  for (const [dexIndex, dex] of state.dexs.entries()) {
    const index = dex.markets.findIndex((market) => market.name === coin)
    if (index >= 0) return perpAssetId(dexIndex, index)
  }
  const pair = state.pairs.find((entry) => entry.name === coin)
  return pair === undefined ? undefined : spotAssetId(pair.index)
}

function isApplied(fault: FakeExchangeFault | undefined): fault is { applied: Exclude<FakeHttpAnswer, "timeout"> } {
  return typeof fault === "object" && "applied" in fault
}

/**
 * The venue's `/exchange` for one network: it rebuilds the digest of the action it is posted, recovers the account
 * that signed it, and treats that address as the account, so a test that passes shows that the bytes posted are the
 * bytes signed. It keeps the nonces it has seen for each account, refuses a nonce seen before or outside its window
 * and an expiry that has passed, applies `cancel` and `cancelByCloid` to the account's open orders, places `order`
 * actions (see `placeOrders`, and `placePositionTpsl` for the grouping `positionTpsl`) and replaces an open order for
 * a `batchModify` (see `modifyOrders`) and applies a leverage or margin change (see `changeLeverage`) and the five
 * actions the user signs as typed data, which it holds to the same checks (see `serveMove` and `applyMove`); any other
 * kind of action is refused as not supported. `inject` makes it misbehave, `nonces` lists what an account used and
 * `withdrawals` the withdrawals it took.
 */
export class FakeExchange {
  readonly #seen = new Map<string, number[]>()
  readonly #withdrawals: FakeWithdrawal[] = []
  readonly #faults: { fault: FakeExchangeFault; once: boolean }[] = []

  /** Makes the next request, or each request, fail as `fault` says; see {@link FakeExchangeFault}. */
  inject(fault: FakeExchangeFault, options: { once?: boolean } = {}): this {
    this.#faults.push({ fault, once: options.once === true })
    return this
  }

  /** The nonces the venue has taken from `address` (any case), in order. */
  nonces(address: string): readonly number[] {
    return this.#seen.get(address.toLowerCase()) ?? []
  }

  /** The withdrawals the venue has taken, in order: who signed them, the amount, the balance it came from, the CCTP domain and the recipient. */
  withdrawals(): readonly FakeWithdrawal[] {
    return this.#withdrawals
  }

  /** The answer to one post at `now`, a fault the test injected taking the place of the venue's. */
  handle(network: HyperliquidNetworkKey, state: FakeNetworkState, body: unknown, now: number): FakeExchangeAnswer {
    const fault = this.#takeFault()
    if (fault === "dropped") return "failed"
    if (fault !== undefined && fault !== "lost" && !isApplied(fault)) return fault
    const answer = this.#serve(network, state, body, now)
    if (fault === "lost") return "failed"
    return isApplied(fault) ? fault.applied : answer
  }

  /** The refusal of a nonce that was used, or that lies outside the window the venue takes; `undefined` for one it takes. */
  #nonceRefusal(seen: readonly number[], nonce: number, now: number): FakeHttpAnswer | undefined {
    if (seen.includes(nonce)) return refusal("Nonce was already used.")
    if (nonce <= now - NONCE_PAST_MS || nonce >= now + NONCE_FUTURE_MS) {
      return refusal("Nonce is too far from the venue's time.")
    }
    return undefined
  }

  /**
   * A send, a transfer or a withdrawal the user signed as typed data: the digest is made again from the posted action,
   * the signer recovered and held to the same nonce rules as an L1 action's, and the move applied (see `applyMove`). Its
   * nonce is taken only when the venue takes the move: a move it refuses leaves the nonce free.
   */
  #serveMove(
    network: HyperliquidNetworkKey,
    state: FakeNetworkState,
    action: Record<string, unknown>,
    nonce: number,
    signature: z.output<typeof BODY>["signature"],
    now: number,
  ): FakeHttpAnswer {
    const move: PostedMove | undefined = readMove(action)
    if (move === undefined || move.nonce !== nonce) return UNREADABLE
    let signer: string
    try {
      const digest = typedDigest(userSignedAction(move.action, nonce, network).typed)
      signer = recoverVenueSigner(digest, signature).toLowerCase()
    } catch (error) {
      if (isToolError(error)) return UNREADABLE
      throw error
    }
    if (!state.accounts.knows(signer)) return refusal(`User or API Wallet ${signer} does not exist.`)
    const seen = this.#seen.get(signer) ?? []
    const unusable = this.#nonceRefusal(seen, nonce, now)
    if (unusable) return unusable
    const outcome = applyMove(state, signer, move, now)
    if ("refusal" in outcome) return refusal(outcome.refusal)
    this.#seen.set(signer, [...seen, nonce])
    if (outcome.withdrawal) this.#withdrawals.push(outcome.withdrawal)
    return { json: { status: "ok", response: { type: "default" } } }
  }

  #takeFault(): FakeExchangeFault | undefined {
    const entry = this.#faults[0]
    if (entry?.once) this.#faults.shift()
    return entry?.fault
  }

  #serve(network: HyperliquidNetworkKey, state: FakeNetworkState, raw: unknown, now: number): FakeHttpAnswer {
    const parsed = BODY.safeParse(raw)
    if (!parsed.success) return UNREADABLE
    const { action, nonce, signature, vaultAddress, expiresAfter } = parsed.data
    if (isMoveAction(action)) return this.#serveMove(network, state, action, nonce, signature, now)
    const cancels = cancelsOf(action)
    if (cancels === "unreadable") return UNREADABLE
    const orders = action.type === "order" ? readOrders(action) : undefined
    if (action.type === "order" && orders === undefined) return UNREADABLE
    const modifies = action.type === "batchModify" ? readModifies(action) : undefined
    if (action.type === "batchModify" && modifies === undefined) return UNREADABLE
    const leverage = isLeverageChange(action) ? readLeverageChange(action) : undefined
    if (isLeverageChange(action) && leverage === undefined) return UNREADABLE
    let signer: string
    try {
      const hash = l1ActionHash(action as WireAction, nonce, vaultAddress ?? null, expiresAfter ?? null)
      signer = recoverVenueSigner(l1Digest(hash, network), signature).toLowerCase()
    } catch (error) {
      if (isToolError(error)) return UNREADABLE
      throw error
    }
    if (!state.accounts.knows(signer)) return refusal(`User or API Wallet ${signer} does not exist.`)
    const seen = this.#seen.get(signer) ?? []
    const unusable = this.#nonceRefusal(seen, nonce, now)
    if (unusable) return unusable
    if (typeof expiresAfter === "number" && expiresAfter <= now) return refusal("Action expired.")
    if (cancels === "other" && orders === undefined && modifies === undefined && leverage === undefined) {
      return refusal(`The action ${String(action.type)} is not supported by the fake.`)
    }
    this.#seen.set(signer, [...seen, nonce])
    const account = state.account(signer)
    if (leverage !== undefined) return changeLeverage(state, account, leverage)
    if (modifies !== undefined) return modifyOrders(state, account, modifies, now)
    if (orders !== undefined) {
      return action.grouping === "positionTpsl"
        ? placePositionTpsl(state, account, orders, now)
        : placeOrders(state, account, orders, now)
    }
    const statuses = (cancels as Cancel[]).map((cancel) => {
      const matches = (order: FakeOpenOrder) =>
        assetIdOf(state, order.coin) === cancel.asset &&
        ("oid" in cancel ? order.oid === cancel.oid : order.cloid?.toLowerCase() === cancel.cloid.toLowerCase())
      return account.cancelOpenOrder(matches, now) ? "success" : { error: NO_SUCH_ORDER }
    })
    return { json: { status: "ok", response: { type: "cancel", data: { statuses } } } }
  }
}

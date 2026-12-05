import { z } from "zod"

/** What the venue says of one order of an action it took: the order's state, or why it did not take effect. */
export type OrderStatus =
  | { kind: "resting"; oid: number; cloid: string | null }
  | { kind: "filled"; oid: number; totalSz: string; avgPx: string; cloid: string | null }
  | { kind: "success" }
  | { kind: "waitingForTrigger" }
  | { kind: "waitingForFill" }
  | { kind: "error"; message: string }

/** What the venue says of one cancel: it took effect, or it did not and says why. */
export type CancelStatus = Extract<OrderStatus, { kind: "success" | "error" }>

/**
 * What the venue answered to a signed action, as far as a tool reads it. `refused` is `{ status: "err" }` with the
 * venue's sentence, which is text from outside. `cancel` and `order` hold one status per order, in the order of the
 * action. `done` is an action with nothing to report. Anything else is unreadable and has no value here.
 */
export type ExchangeAnswer =
  | { kind: "refused"; sentence: string }
  | { kind: "cancel"; statuses: readonly CancelStatus[] }
  | { kind: "order"; statuses: readonly OrderStatus[] }
  | { kind: "done" }

const oid = z.number().int()
const cloid = z.string().optional()

const success = z.literal("success").transform((): CancelStatus => ({ kind: "success" }))

const failure = z
  .looseObject({ error: z.string() })
  .transform(({ error }): CancelStatus => ({ kind: "error", message: error }))

const cancelStatus = z.union([success, failure])

const orderStatus = z.union([
  success,
  failure,
  z.enum(["waitingForTrigger", "waitingForFill"]).transform((kind): OrderStatus => ({ kind })),
  z
    .looseObject({ resting: z.looseObject({ oid, cloid }) })
    .transform(({ resting }): OrderStatus => ({ kind: "resting", oid: resting.oid, cloid: resting.cloid ?? null })),
  z
    .looseObject({ filled: z.looseObject({ oid, cloid, totalSz: z.string(), avgPx: z.string() }) })
    .transform(({ filled }): OrderStatus => ({
      kind: "filled",
      oid: filled.oid,
      totalSz: filled.totalSz,
      avgPx: filled.avgPx,
      cloid: filled.cloid ?? null,
    })),
])

const answer = z.union([
  z.looseObject({ status: z.literal("err"), response: z.string() }),
  z.looseObject({
    status: z.literal("ok"),
    response: z.discriminatedUnion("type", [
      z.looseObject({
        type: z.literal("cancel"),
        data: z.looseObject({ statuses: z.array(cancelStatus) }),
      }),
      z.looseObject({
        type: z.literal("order"),
        data: z.looseObject({ statuses: z.array(orderStatus) }),
      }),
      z.looseObject({ type: z.literal("default") }),
    ]),
  }),
])

/**
 * The venue's answer to a signed action read as `ExchangeAnswer`, or `undefined` when it is of a shape this does not
 * know: such an answer says nothing of whether the action was taken. A key the read does not use is ignored.
 */
export function parseExchangeAnswer(json: unknown): ExchangeAnswer | undefined {
  const parsed = answer.safeParse(json)
  if (!parsed.success) return undefined
  const { data } = parsed
  if (data.status === "err") return { kind: "refused", sentence: data.response }
  const { response } = data
  if (response.type === "cancel") return { kind: "cancel", statuses: response.data.statuses }
  if (response.type === "order") return { kind: "order", statuses: response.data.statuses }
  return { kind: "done" }
}

/** Whether the answer lists statuses and none of them took effect: every one is an error. An answer with no statuses is no such case. */
export function noneTookEffect(parsed: ExchangeAnswer): boolean {
  if (parsed.kind !== "cancel" && parsed.kind !== "order") return false
  return parsed.statuses.length > 0 && parsed.statuses.every((status) => status.kind === "error")
}

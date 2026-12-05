import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { dexRefSchema } from "./read.dexref.schema"
import { MAX_TEXT_CHARS } from "./text"
import { HISTORICAL_ORDERS_CAP } from "./venue.orders"

/** How many orders a list holds when the call gives no `limit`. */
export const ORDERS_DEFAULT_LIMIT = 50

/** The most orders a `limit` may ask for. */
export const ORDERS_MAX_LIMIT = 200

/** The most child orders an order lists. */
export const MAX_CHILDREN = 10

const figure = (text: string) => z.string().describe(`${text} A decimal as the venue wrote it.`)

const triggerSchema = z.object({
  price: figure("The price that triggers the order."),
  condition: z
    .string()
    .describe(`The venue's description of the trigger, as it wrote it; cut to ${MAX_TEXT_CHARS} characters.`),
  position_tpsl: z.boolean().describe("Whether the order is a take-profit or stop of a whole position."),
})

const childSchema = z.object({
  coin: z
    .string()
    .describe(
      "The market's name as the venue takes it: `BTC`, `xyz:GOLD` on a builder dex, `@107` or `PURR/USDC` for a spot pair.",
    ),
  side: z.enum(["buy", "sell"]).describe("The venue's `B` is a buy and `A` a sell."),
  type: z
    .string()
    .describe(
      `The venue's order type (\`Limit\`, \`Stop Market\`, \`Take Profit Limit\`, ...), as it wrote it; cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  tif: z
    .string()
    .nullable()
    .describe(
      `The time in force (\`Gtc\`, \`Ioc\`, \`Alo\`, ...); null when the venue gives none. Cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  price: figure("The limit price."),
  size: figure("The size still open, in the coin."),
  original_size: figure("The size the order was placed with."),
  reduce_only: z.boolean().describe("Whether the order can only reduce a position."),
  trigger: triggerSchema.nullable().describe("A trigger order's trigger; null for an order that is not one."),
  oid: z.number().int().describe("The venue's order id."),
  cloid: z.string().nullable().describe("The client order id, `0x` and 32 hex digits; null when there is none."),
  time: z.string().describe("When the order was placed or last changed, ISO 8601 UTC to the second."),
})

const orderSchema = childSchema.extend({
  children: z
    .array(childSchema)
    .describe(`The order's child orders (a take-profit or a stop attached to it), at most ${MAX_CHILDREN}.`),
  children_omitted: z.number().int().describe(`Child orders beyond the ${MAX_CHILDREN} listed.`),
})

const statusFields = {
  status: z
    .string()
    .describe(
      `The venue's word for the order's state (\`open\`, \`filled\`, \`canceled\`, \`triggered\`, \`rejected\`, or a reason), as it wrote it; cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  status_time: z.string().describe("When the order reached that status, ISO 8601 UTC to the second."),
}

const head = {
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the orders were read from."),
  address: z.string().describe("The address, in EIP-55 form."),
}

const openSchema = z.object({
  ...head,
  view: z.literal("open"),
  dex: dexRefSchema.describe("The dex the orders were read from. The own dex's list holds the spot orders too."),
  orders: z.array(orderSchema).describe("The open orders in the venue's order, at most `limit` of them."),
  orders_omitted: z.number().int().describe("Open orders beyond `limit`."),
  dexs_not_read: z.string().describe("Which dexs' open orders this read does not hold."),
})

const foundSchema = z.object({
  ...head,
  view: z.literal("order"),
  found: z.literal(true),
  order: orderSchema,
  ...statusFields,
})

const notFoundSchema = z.object({
  ...head,
  view: z.literal("order"),
  found: z.literal(false),
  note: z
    .string()
    .describe(
      "That the venue knows no such order for this address now: one it never had, one it no longer keeps (it drops ended orders after a while), or one of another account or asked through an agent wallet's address.",
    ),
})

const historySchema = z.object({
  ...head,
  view: z.literal("history"),
  orders: z
    .array(orderSchema.extend(statusFields))
    .describe(
      "The venue's rows, one for each status an order reached, newest status first as the venue gives them and not merged, at most `limit` of them. An order that went through several statuses appears once for each (the same `oid` as `canceled` and as `open`), so the rows count status events, not orders, and the newest row of an `oid` is where it stands.",
    ),
  orders_omitted: z.number().int().describe("Rows beyond `limit` that the venue gave."),
  venue_cap_reached: z
    .boolean()
    .describe(
      `Whether the venue returned its ${HISTORICAL_ORDERS_CAP} rows: it keeps no more in what it answers, so older rows exist that no read sees.`,
    ),
})

/** The `orders` result of `web3_hyperliquid_read`: the open orders of a dex, one order, or the order history. */
export const ordersSchema = z.union([openSchema, foundSchema, notFoundSchema, historySchema])

/** The `orders` result as a value. */
export type OrdersResult = z.output<typeof ordersSchema>

/** One order, with its child orders. */
export type OrderView = z.output<typeof orderSchema>

/** One child order: an order without children of its own. */
export type ChildOrderView = z.output<typeof childSchema>

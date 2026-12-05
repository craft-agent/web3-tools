import { z } from "zod"
import { CLOID_PATTERN, dexField, networkField } from "./cancel.schema"
import { figure, orderOutput } from "./order.schema"

/** The arguments of `web3_hyperliquid_modify`: whose order, on which market, named by id or by client id, and the new order's price and size. */
export const modifyInput = z.object({
  network: networkField,
  account: z
    .string()
    .optional()
    .describe(
      "The wallet whose order is modified: its label, with #<index> for an account of a seed phrase (main#3). Left out, the only wallet.",
    ),
  coin: z
    .string()
    .min(1)
    .describe(
      "The market the order is on, named as web3_hyperliquid_read names one: a perp as the venue names it (`BTC`, `xyz:GOLD`, or `GOLD` with `dex`), a spot pair as `BASE/QUOTE` by its tokens' exact names or as `@N` by its index. A name the venue does not list is not found, a delisted perp takes no order, and a spot pair's name that two pairs share is refused with candidates.",
    ),
  dex: dexField,
  oid: z
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .optional()
    .describe(
      "The order to replace, by the venue's order id: a whole number above 0. Give exactly one of oid and cloid.",
    ),
  cloid: z
    .string()
    .regex(CLOID_PATTERN)
    .optional()
    .describe(
      "The order to replace, by the client order id it was placed with: 0x and 32 lower case hex digits. Give exactly one of oid and cloid.",
    ),
  price: figure(
    "The new order's whole price, a decimal string, not a change to the old one: a limit price at most 5 significant figures and the market's price decimals (6 less its size decimals for a perp, 8 less for a spot pair), a whole number always. One off the step is refused with the valid prices on either side, never rounded.",
  ),
  size: figure(
    "The new order's whole size, in the coin's units (a spot pair's base token), as a decimal string with at most the market's size decimals (`sz_decimals` of web3_hyperliquid_read): not the part that is left of the old one, and never an amount of dollars. One with more decimals is refused with the valid sizes on either side, never rounded.",
  ),
})

/** What the call named as the order it replaces, which no longer exists once the venue took the modify. */
const replacedOrder = z.object({
  oid: z.number().nullable().describe("The order's id when it was named by id; null when it was named by client id."),
  cloid: z
    .string()
    .nullable()
    .describe("The order's client order id when it was named by client id; null when it was named by id."),
})

/** The result of `web3_hyperliquid_modify`: the result of an order, whose one order is the new one, and the order it replaced. */
export const modifyOutput = orderOutput.extend({
  replaced: replacedOrder.describe(
    "The order the call replaced, as the call named it. Once the venue took the modify it no longer exists: its id is gone, and the new order has an id and a client order id of its own, in orders.",
  ),
  orders: orderOutput.shape.orders.describe(
    "One entry for the new order: its new client order id, which the signer and the nonce give, and its new order id when it is resting or filled.",
  ),
})

/** The arguments of a modify, as `invoke` hands them over. */
export type ModifyArgs = z.output<typeof modifyInput>

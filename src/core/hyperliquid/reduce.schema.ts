import { z } from "zod"
import { dexField, networkField } from "./cancel.schema"
import { figure, orderOutput, placedOrder } from "./order.schema"

/** What a reduce is: a close at the worst price it may fill at, a reduce-only limit order, or a take-profit and stop-loss on the position. */
export const REDUCE_KINDS = ["close", "limit", "tpsl"] as const

/** One of the {@link REDUCE_KINDS}. */
export type ReduceKind = (typeof REDUCE_KINDS)[number]

/** The arguments of `web3_hyperliquid_reduce`: whose position, on which perp, how it is reduced, on which side and by how much. */
export const reduceInput = z.object({
  network: networkField,
  account: z
    .string()
    .optional()
    .describe(
      "The wallet whose position is reduced: its label, with #<index> for an account of a seed phrase (main#3). Left out, the only wallet.",
    ),
  coin: z
    .string()
    .min(1)
    .describe(
      "The perp market the wallet holds a position in, named as web3_hyperliquid_read names one: as the venue names it (`BTC`, `xyz:GOLD`, or `GOLD` with `dex`). A spot pair holds no position and is refused. A name the venue does not list is not found, and a delisted perp takes no order.",
    ),
  dex: dexField,
  kind: z
    .enum(REDUCE_KINDS)
    .describe(
      "`close` is an immediate-or-cancel reduce-only order at `price`, the worst price it may fill at. `limit` is a reduce-only limit order resting at `price` or better (see `tif`). `tpsl` places a take-profit and a stop-loss on the whole position, from `tp` and `sl`.",
    ),
  side: z
    .enum(["buy", "sell"])
    .describe(
      "The side that reduces the position: `sell` reduces a long and `buy` a short. The other side would add to it and is refused, naming the side that reduces it.",
    ),
  size: figure(
    "How much to reduce, in the coin's units, as a decimal string with at most the market's size decimals (`sz_decimals` of web3_hyperliquid_read). At most the position's size, which web3_hyperliquid_read (method account) gives as `size`: pass it as it is written. With `tpsl` it must equal the position's size. Never an amount of dollars, and never rounded: one with more decimals is refused with the valid sizes on either side.",
  ),
  price: figure(
    "A decimal string, with `close` and `limit` and refused with `tpsl`. For `close`, the worst price the order may fill at: from the mid up to 5% above it for a buy, from 5% below it up to the mid for a sell; one outside that is refused. For `limit`, the limit price. At most 5 significant figures and the market's price decimals (6 less its size decimals), a whole number always. One off the step is refused with the valid prices on either side, never rounded.",
  ).optional(),
  tif: z
    .enum(["gtc", "alo", "ioc"])
    .optional()
    .describe(
      "Only with `limit`: `gtc` rests until canceled (the default), `alo` is post only (the venue refuses it if it would fill at once), `ioc` fills now or not at all. Refused with `close` and `tpsl`.",
    ),
  tp: figure(
    "Only with `tpsl`. A take-profit trigger price: a reduce-only order of the position's size on the side `side` fires at the trigger and fills at the market, with a worst price a tenth beyond it. For a long (`sell`) it must be above the mark price and for a short (`buy`) below it; one on the other side would fire at once and is refused. On the same price step as `price`. At least one of `tp` and `sl`.",
  ).optional(),
  sl: figure(
    "Only with `tpsl`. A stop-loss trigger price, placed as `tp` is: for a long (`sell`) it must be below the mark price and for a short (`buy`) above it. On the same price step as `price`. At least one of `tp` and `sl`; not the same price as `tp`.",
  ).optional(),
})

/** The result of `web3_hyperliquid_reduce`: the result of an order, whose orders are the reduce's own. */
export const reduceOutput = orderOutput.extend({
  orders: z
    .array(placedOrder)
    .describe(
      "One entry for each order of the action: the order for `close` and `limit`, the take-profit and then the stop-loss leg for `tpsl`.",
    ),
})

/** The arguments of a reduce, as `invoke` hands them over. */
export type ReduceArgs = z.output<typeof reduceInput>

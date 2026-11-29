import { z } from "zod"

/** Whose figure a price is; CoinGecko's terms require the credit. */
export const PRICE_SOURCE = "CoinGecko"

/** What a testnet's price says: its tokens are worth nothing, so none is asked for. */
export const TESTNET_REASON = "a testnet has no price"

const pricedSchema = z.object({
  status: z.literal("priced"),
  usd: z
    .string()
    .describe(
      "The price of one whole token in USD, a decimal string rounded to 8 significant digits, in plain notation.",
    ),
  change_24h_pct: z
    .number()
    .nullable()
    .describe("The change over 24 hours in percent, to 2 decimals; null when not given."),
  market_cap_usd: z
    .string()
    .nullable()
    .describe("The market capitalisation in USD to 2 decimals; null when CoinGecko gives none or 0."),
  as_of: z.string().nullable().describe("When CoinGecko last updated the price (ISO 8601, UTC); null when not given."),
  source: z.literal(PRICE_SOURCE),
})

const unpricedSchema = z.object({
  status: z.literal("unpriced"),
  source: z.literal(PRICE_SOURCE).describe("CoinGecko answered, and has no price for it."),
})

const notReadSchema = z.object({
  status: z.literal("not_read"),
  reason: z
    .string()
    .describe("Why the price could not be read (a rate limit, the network, ...): never a sign of no price."),
})

const noneSchema = z.object({
  status: z.literal("none"),
  reason: z.literal(TESTNET_REASON),
})

/** A price as a read gives it: an estimate with its source and time, or why there is none. */
export const priceSchema = z
  .discriminatedUnion("status", [pricedSchema, unpricedSchema, notReadSchema, noneSchema])
  .describe(
    "A CoinGecko estimate: priced (with the time CoinGecko gives), unpriced (CoinGecko answered without it), not_read (the lookup failed, which says nothing about the price) or none (a testnet).",
  )

/** A price as a read gives it. */
export type Price = z.output<typeof priceSchema>

/** A price CoinGecko gave. */
export type PricedPrice = Extract<Price, { status: "priced" }>

/** CoinGecko answered without a price. */
export const UNPRICED: Price = { status: "unpriced", source: PRICE_SOURCE }

/** A testnet's token has no price. */
export const TESTNET_PRICE: Price = { status: "none", reason: TESTNET_REASON }

/** A failed lookup, which is never read as "no price". */
export function notReadPrice(reason: string): Price {
  return { status: "not_read", reason }
}

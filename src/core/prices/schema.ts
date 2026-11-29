import { z } from "zod"

/** Whose figure a price is; CoinGecko's terms require the credit. */
export const PRICE_SOURCE = "CoinGecko"

/** The other source of a Solana token's price, for a token CoinGecko does not price. */
export const JUPITER_SOURCE = "Jupiter"

const sourceSchema = z.enum([PRICE_SOURCE, JUPITER_SOURCE])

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
  as_of: z.string().nullable().describe("When the source last updated the price (ISO 8601, UTC); null when not given."),
  liquidity_usd: z
    .string()
    .nullable()
    .describe(
      "The liquidity in USD that Jupiter reports behind its price, to 2 decimals: a price on thin liquidity moves with one trade. Null for a CoinGecko price, and when Jupiter gives none.",
    ),
  source: sourceSchema.describe(
    "Whose estimate the price is: CoinGecko, or Jupiter for a token CoinGecko does not price.",
  ),
})

const unpricedSchema = z.object({
  status: z.literal("unpriced"),
  source: sourceSchema.describe("The source that answered, and has no price for it."),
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
    "An estimate with its source: priced (with the time the source gives), unpriced (the source answered without it), not_read (the lookup failed, which says nothing about the price) or none (a testnet).",
  )

/** A price as a read gives it. */
export type Price = z.output<typeof priceSchema>

/** A price a source gave. */
export type PricedPrice = Extract<Price, { status: "priced" }>

/** CoinGecko answered without a price. */
export const UNPRICED: Price = { status: "unpriced", source: PRICE_SOURCE }

/** Jupiter answered without a price: it leaves out a token it will not price. */
export const UNPRICED_BY_JUPITER: Price = { status: "unpriced", source: JUPITER_SOURCE }

/** A testnet's token has no price. */
export const TESTNET_PRICE: Price = { status: "none", reason: TESTNET_REASON }

/** A failed lookup, which is never read as "no price". */
export function notReadPrice(reason: string): Price {
  return { status: "not_read", reason }
}

import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { dexRefSchema } from "./read.dexref.schema"
import { MAX_TEXT_CHARS } from "./text"

/** The most spot balances a result lists. */
export const MAX_BALANCES = 50

/** The most positions a result lists, across every dex. */
export const MAX_POSITIONS = 50

/** The most builder dexs one call reads the perp state of. */
export const MAX_BUILDER_DEXS = 30

/** The most dexs a result names, of those that failed and of those the cap left unasked, each. */
export const MAX_DEXS_NAMED = 20

const figure = (text: string) => z.string().describe(`${text} A decimal as the venue wrote it.`)

const roleSchema = z
  .object({
    kind: z
      .string()
      .describe(
        `\`user\`, \`agent\`, \`vault\`, \`sub_account\`, \`missing\` (the venue has never seen the address), or another word of the venue's as it wrote it, cut to ${MAX_TEXT_CHARS} characters.`,
      ),
    master: z.string().nullable().describe("A sub-account: its master's address, in EIP-55 form; else null."),
    user: z.string().nullable().describe("An agent: the address it signs for, in EIP-55 form; else null."),
  })
  .describe("What the address is to the venue; null when that read failed (see `not_read`).")

const modeSchema = z.object({
  value: z
    .string()
    .describe(
      `\`default\`, \`disabled\`, \`unified_account\`, \`portfolio_margin\`, \`dex_abstraction\` (discontinued), or another word of the venue's as it wrote it, cut to ${MAX_TEXT_CHARS} characters.`,
    ),
  unified: z
    .boolean()
    .describe(
      "True for `unified_account` and `portfolio_margin`: the venue then keeps one balance per asset for spot and every perp dex, shown in `balances`.",
    ),
})

const rateSchema = z.object({
  rate: z.string().describe("The fee as a fraction, as the venue wrote it (`0.00045` is 4.5 basis points)."),
  bps: z
    .string()
    .describe(
      "The rate times 10000, in basis points, exact up to 4 decimals; negative for a rebate paid to the maker.",
    ),
})

const takerMakerSchema = z.object({
  taker: rateSchema.describe("The rate of an order that takes liquidity."),
  maker: rateSchema.describe("The rate of an order that adds liquidity; negative for a rebate."),
})

const scheduleSchema = z.object({
  taker: figure("The base rate of an order that takes liquidity, as a fraction."),
  maker: figure("The base rate of an order that adds liquidity, as a fraction."),
})

const feesSchema = z
  .object({
    perp: takerMakerSchema.describe("The account's perp rates."),
    spot: takerMakerSchema.describe("The account's spot rates."),
    referral_discount: figure("The referral discount now in effect, as a fraction."),
    staking_discount: z
      .object({
        discount: figure("The discount the account's staking earns, as a fraction."),
        bps_of_max_supply: figure("The staked amount, in basis points of the maximum supply."),
      })
      .nullable()
      .describe("The staking discount in effect; null when there is none."),
    schedule: z
      .object({ perp: scheduleSchema, spot: scheduleSchema })
      .describe("The base rates before the account's tier and discounts, as fractions. The tier tables are not read."),
    recent_volume: z
      .object({
        taker: z.string().describe("The notional the account took over the days the venue reports, summed exactly."),
        maker: z.string().describe("The notional the account added over the days the venue reports, summed exactly."),
        days: z.number().int().describe("How many days the venue reported (about 15)."),
        from: z.string().nullable().describe("The first day reported, `YYYY-MM-DD`; null for none."),
        to: z.string().nullable().describe("The last day reported, `YYYY-MM-DD`; null for none."),
      })
      .describe("The account's taker and maker volume, in USD, over the days the venue reports."),
  })
  .nullable()
  .describe("The account's fee rates; null when that read failed (see `not_read`).")

const balanceSchema = z.object({
  coin: z.string().describe(`The token's name, as its deployer chose it; cut to ${MAX_TEXT_CHARS} characters.`),
  token: z
    .number()
    .int()
    .nullable()
    .describe("The spot token's index; null for a special balance the venue gives no index for."),
  total: figure("The amount held, in the token."),
  hold: figure("The part of it held by open orders."),
  available: z.string().describe("total less hold, exact."),
  entry_notional: figure("The cost basis, in USD."),
})

const leverageSchema = z.object({
  type: z.enum(["cross", "isolated"]).describe("Whether the position shares the account's margin or has its own."),
  value: z.number().int().describe("The leverage set on the position."),
  raw_usd: z.string().nullable().describe("Isolated only: the margin raw USD of the position; else null."),
})

const positionSchema = z.object({
  coin: z
    .string()
    .describe("The market's name as the venue takes it: `BTC` on the own dex, `xyz:GOLD` on a builder dex."),
  side: z.enum(["long", "short"]).describe("The venue's size is signed: positive is long, negative short."),
  size: z.string().describe("The absolute size, in the coin."),
  entry: figure("The average entry price."),
  value: figure("The position's notional value at the mark price."),
  unrealized_pnl: figure("The unrealized profit or loss."),
  return_on_equity_pct: z.string().describe("The venue's return on equity times 100, to 2 decimals."),
  leverage: leverageSchema,
  liquidation: z.string().nullable().describe("The liquidation price as the venue wrote it; null when it gives none."),
  margin_used: figure("The margin the position holds."),
  max_leverage: z.number().int().describe("The highest leverage the venue allows on the market."),
  funding: z
    .object({
      all_time: figure("Funding over the position's whole life."),
      since_open: figure("Funding since the position was opened."),
      since_change: figure("Funding since the position's size last changed."),
    })
    .describe("Funding in the venue's sign: positive is paid by the position, negative received."),
})

const unifiedFigure = (text: string) =>
  figure(`${text} Null when the account is unified: the venue gives no figure for a dex then.`).nullable()

const perpSchema = z.object({
  dex: dexRefSchema,
  account_value: unifiedFigure("The dex's account value, in the dex's collateral."),
  withdrawable: unifiedFigure("The amount withdrawable, in the dex's collateral."),
  position_notional: figure("The notional of the dex's positions."),
  margin_used: figure("The margin the dex's positions hold."),
  raw_usd: figure("The raw USD balance of the dex's account."),
  cross: z
    .object({
      account_value: unifiedFigure("The cross account value."),
      position_notional: figure("The notional of the cross positions."),
      margin_used: figure("The margin the cross positions hold."),
      maintenance_margin: figure("The maintenance margin the cross positions need."),
    })
    .describe("The cross-margin part of the account."),
  positions: z.array(positionSchema).describe("The open positions on the dex, in the venue's order."),
})

const dexNotReadSchema = z.object({
  name: z.string().describe(`The dex's name; cut to ${MAX_TEXT_CHARS} characters.`),
  reason: z.string().describe("Why: the read failed with this error code and message."),
})

/** The `account` result of `web3_hyperliquid_read`. */
export const accountSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the account was read from."),
  address: z.string().describe("The address, in EIP-55 form."),
  time: z.string().describe("When the venue took the own dex's state, ISO 8601 UTC to the second."),
  role: roleSchema.nullable(),
  mode: modeSchema.describe("How the account keeps its balances."),
  notes: z
    .array(z.string())
    .describe("Plain sentences that apply to this account: never seen, an agent wallet, a unified account."),
  fees: feesSchema,
  balances: z
    .array(balanceSchema)
    .describe(
      `The spot balances in the venue's order, at most ${MAX_BALANCES}; amounts of different tokens are not one unit, so none is ranked. For a unified account these are the balances for spot and every perp dex.`,
    ),
  balances_zero: z.number().int().describe("Balances left out because their total and hold are both 0."),
  balances_omitted: z.number().int().describe(`Balances beyond the ${MAX_BALANCES} listed.`),
  perps: z
    .array(perpSchema)
    .describe(
      "One entry for each dex read that holds something (a position, margin used, or for a non-unified account an account value), in the venue's order.",
    ),
  positions_omitted: z.number().int().describe(`Positions beyond the ${MAX_POSITIONS} listed, across every dex.`),
  dexs_read: z.number().int().describe("How many perp dexs were read, the venue's own included."),
  dexs_empty: z.number().int().describe("How many of them hold nothing, so have no entry in `perps`."),
  dexs_not_read: z
    .array(dexNotReadSchema)
    .describe(
      `Builder dexs whose state was asked for and could not be read, at most ${MAX_DEXS_NAMED}. A dex named here may hold positions this result does not show.`,
    ),
  dexs_not_read_omitted: z.number().int().describe(`Failed dexs beyond the ${MAX_DEXS_NAMED} listed.`),
  dexs_not_asked: z
    .object({
      count: z.number().int().describe(`How many builder dexs the call's cap of ${MAX_BUILDER_DEXS} left unasked.`),
      names: z
        .array(z.string())
        .describe(
          `The names of the first ${MAX_DEXS_NAMED} of them, in the venue's order, cut to ${MAX_TEXT_CHARS} characters; name one with \`dex\` to read it.`,
        ),
    })
    .describe("The builder dexs the call did not ask for; they may hold positions this result does not show."),
  not_read: z.array(z.string()).describe("What this read did not cover and which reads failed."),
})

/** The `account` result as a value. */
export type AccountResult = z.output<typeof accountSchema>

/** One open position of the `account` result. */
export type PositionView = z.output<typeof positionSchema>

/** One dex's entry of the `account` result. */
export type PerpView = z.output<typeof perpSchema>

/** One builder dex the result names as not read. */
export type DexNotRead = z.output<typeof dexNotReadSchema>

/** The `fees` of the `account` result, when they were read. */
export type FeesView = NonNullable<AccountResult["fees"]>

/** The `role` of the `account` result, when it was read. */
export type RoleView = NonNullable<AccountResult["role"]>

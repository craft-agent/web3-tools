import { z } from "zod"
import { dexField, networkField } from "./cancel.schema"
import { figure } from "./order.schema"
import type { VenueOutcome } from "./write.driver"

/** What a call changes: the leverage of a market, or the isolated margin of a position. It is also the kind of the ledger row the call leaves. */
export const LEVERAGE_KINDS = ["leverage", "margin"] as const

/** One of the {@link LEVERAGE_KINDS}. */
export type LeverageKind = (typeof LEVERAGE_KINDS)[number]

/** The modes a leverage is set in: shared across the account's positions, or the position's own. */
export const LEVERAGE_MODES = ["cross", "isolated"] as const

/** One of the {@link LEVERAGE_MODES}. */
export type LeverageMode = (typeof LEVERAGE_MODES)[number]

/** The ways isolated margin moves: into the position, or out of it. */
export const MARGIN_DIRECTIONS = ["add", "remove"] as const

/** One of the {@link MARGIN_DIRECTIONS}. */
export type MarginDirection = (typeof MARGIN_DIRECTIONS)[number]

/** How a call stands: the venue took the action, or said nothing that could be read. The venue's refusal fails the call. */
export const LEVERAGE_OUTCOMES = ["confirmed", "unknown"] as const satisfies readonly VenueOutcome[]

/** The arguments of `web3_hyperliquid_leverage`: whose wallet, on which perp, and the leverage or the margin that changes. */
export const leverageInput = z.object({
  network: networkField,
  account: z
    .string()
    .optional()
    .describe(
      "The wallet whose leverage or margin is changed: its label, with #<index> for an account of a seed phrase (main#3). Left out, the only wallet.",
    ),
  coin: z
    .string()
    .min(1)
    .describe(
      "The perp market, named as web3_hyperliquid_read names one: as the venue names it (`BTC`, `xyz:GOLD`, or `GOLD` with `dex`). A spot pair has no leverage or margin and is refused. A name the venue does not list is not found, and a delisted perp takes no change.",
    ),
  dex: dexField,
  kind: z
    .enum(LEVERAGE_KINDS)
    .describe(
      "`leverage` sets the market's leverage, from `leverage` and `mode`. `margin` adds isolated margin to the wallet's position on the market or removes some, from `amount` and `direction`.",
    ),
  leverage: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Only with `leverage`: the leverage to set, a whole number from 1 (5 is 5x). At most the market's maximum, which the refusal names.",
    ),
  mode: z
    .enum(LEVERAGE_MODES)
    .optional()
    .describe(
      "Only with `leverage`: `cross` shares the account's margin across its positions, `isolated` gives each position its own. `cross` is refused on a market that is isolated only.",
    ),
  amount: figure(
    "Only with `margin`: how much margin to move, in the collateral token of the market's dex (USDC for most perps), as a decimal string above 0 with at most 6 decimals. One with more decimals is refused, never rounded.",
  ).optional(),
  direction: z
    .enum(MARGIN_DIRECTIONS)
    .optional()
    .describe(
      "Only with `margin`: `add` moves margin into the isolated position, `remove` takes margin out of it. How much can be removed is the venue's to answer.",
    ),
})

/** The result of `web3_hyperliquid_leverage`. */
export const leverageOutput = z.object({
  network: z.string().describe("The network's key."),
  account: z.string().describe("The wallet's address, whose leverage or margin was changed."),
  coin: z.string().describe("The market as the venue names it (`BTC`, `xyz:GOLD`)."),
  kind: z.enum(LEVERAGE_KINDS).describe("What the call changed: the market's leverage, or a position's margin."),
  hash: z.string().describe("The hash of the signed action, which the action is known by."),
  ledger_row: z.string().describe("The id of the change's row in the ledger."),
  outcome: z
    .enum(LEVERAGE_OUTCOMES)
    .describe(
      "confirmed: the venue took the action. unknown: no answer could be read, so the change may have been taken (see note).",
    ),
  expires_at: z
    .string()
    .describe(
      "ISO 8601: when the signed action stops being valid, a minute after its nonce. A change not taken by then never will be.",
    ),
  note: z.string().nullable().describe("What to do when outcome is unknown; otherwise null."),
})

/** The arguments of a leverage or margin change, as `invoke` hands them over. */
export type LeverageArgs = z.output<typeof leverageInput>

import { z } from "zod"
import { forwardPageSchema, SUMMARY_LIST_CAP } from "./read.history.schema"
import { MAX_TEXT_CHARS } from "./text"

/** How many entries a page holds when the call gives no `limit`. */
export const LEDGER_DEFAULT_LIMIT = 50

/** The most entries a `limit` may ask for. */
export const LEDGER_MAX_LIMIT = 200

/** Which way an entry moved funds relative to the address read. */
export const DIRECTIONS = ["in", "out", "internal"] as const

/** One of the {@link DIRECTIONS}. */
export type Direction = (typeof DIRECTIONS)[number]

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()])

/** A value one level below a field of `more`: a scalar, or a list or object of scalars. */
const innerSchema = z.union([scalarSchema, z.array(scalarSchema), z.record(z.string(), scalarSchema)])

/**
 * A field of a delta the entry has no named place for: a scalar, or a list or an object whose items are scalars or
 * lists or objects of scalars (a liquidation's positions are a list of objects). Nothing deeper is kept.
 */
const moreValueSchema = z.union([scalarSchema, z.array(innerSchema), z.record(z.string(), innerSchema)])

/** The value of a field of `more`, as the shallow shape above. */
export type MoreValue = z.output<typeof moreValueSchema>

const figure = (text: string) => z.string().optional().describe(`${text} A decimal as the venue wrote it.`)

const entrySchema = z.object({
  time: z.string().describe("When the venue booked the update, ISO 8601 UTC with milliseconds."),
  hash: z.string().describe("The venue's hash of the update."),
  type: z
    .string()
    .describe(
      `The venue's word for the update (\`deposit\`, \`withdraw\`, \`internalTransfer\`, \`spotTransfer\`, \`send\`, \`liquidation\`, ...), as it wrote it; cut to ${MAX_TEXT_CHARS} characters. A type this read has never seen is returned all the same.`,
    ),
  usdc: figure("The USDC amount, where the type has one."),
  token: z
    .string()
    .optional()
    .describe(`The venue's name of the token moved, where the type has one; cut to ${MAX_TEXT_CHARS} characters.`),
  amount: figure("The amount of `token`."),
  usdc_value: figure("The venue's USDC value of the amount."),
  from: z
    .string()
    .optional()
    .describe(
      "The venue's `user` of a transfer: where funds came from, in EIP-55 form; absent when none or not an address.",
    ),
  to: z
    .string()
    .optional()
    .describe("The venue's `destination` of a transfer, in EIP-55 form; absent when none or not an address."),
  fee: figure("The fee of a withdrawal or a transfer, in `fee_token` (USDC where the venue names none)."),
  fee_token: z
    .string()
    .optional()
    .describe(`The token of \`fee\`, where the venue names it; cut to ${MAX_TEXT_CHARS} characters.`),
  to_perp: z.boolean().optional().describe("An account class transfer: true when the funds went to the perp account."),
  is_deposit: z.boolean().optional().describe("A staking transfer: true when it staked, false when it unstaked."),
  vault: z.string().optional().describe("A vault update: the vault's address, in EIP-55 form."),
  direction: z
    .enum(DIRECTIONS)
    .optional()
    .describe(
      "`in`, `out` or `internal` relative to the address read, told from the type and the `from` and `to` addresses; absent where they do not decide it.",
    ),
  more: z
    .record(z.string(), moreValueSchema)
    .describe(
      "Every field of the venue's update that has no named place above, as the venue wrote it, under the venue's own key: strings (cut), numbers, booleans and null, and lists and objects of them kept shallow (a liquidation's positions are `[{ coin, size }]`).",
    ),
  more_omitted: z
    .number()
    .int()
    .describe("How many fields, list items or objects of `more` were left out for being too many or too deep."),
})

/** One ledger entry of the result. */
export type LedgerEntry = z.output<typeof entrySchema>

const summarySchema = z
  .object({
    entries: z.number().int().describe("How many entries the page holds."),
    by_type: z
      .array(z.object({ type: z.string(), entries: z.number().int() }))
      .describe(`The page's types with their counts, the most first, at most ${SUMMARY_LIST_CAP}.`),
    by_type_omitted: z.number().int().describe(`Types beyond the ${SUMMARY_LIST_CAP} listed.`),
    usdc_in: z
      .string()
      .describe(
        "The `usdc` of the entries whose direction is `in`, summed exactly. Only entries with a known direction and a `usdc` count: a lead, not an account statement.",
      ),
    usdc_out: z.string().describe("The same for the entries whose direction is `out`."),
  })
  .nullable()
  .describe("Over the entries of the page; null when the page is empty.")

/** The `ledger` result of `web3_hyperliquid_read`. */
export const ledgerSchema = forwardPageSchema.extend({
  entries: z.array(entrySchema).describe("The page's entries, oldest first, as the venue booked them."),
  summary: summarySchema,
  note: z
    .string()
    .describe("What this is not: fills and funding, staking rewards, vault equity and sub-accounts' ledgers."),
})

/** The `ledger` result as a value. */
export type LedgerResult = z.output<typeof ledgerSchema>

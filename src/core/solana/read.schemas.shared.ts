import { z } from "zod"

/** The slot a read took its cluster state at; `slots` is set when a later request of the read was answered at a later slot. */
export const slotSummarySchema = z.object({
  slot: z
    .string()
    .describe("The slot the read's first answer came from: the oldest state any of its values was read at."),
  slots: z
    .object({
      from: z.string().describe("The slot of the first answer."),
      to: z.string().describe("The slot of the latest answer."),
    })
    .nullable()
    .describe(
      "Set when a later request of the read was answered from a later slot, so its values span both; else null.",
    ),
})

/** What a result carries to name the slot or slots it read. */
export type SlotSummary = z.output<typeof slotSummarySchema>

/** An amount of a token in its smallest unit and with its decimals applied. */
export const amountSchema = z.object({
  raw: z.string().describe("The amount in the token's smallest unit."),
  formatted: z.string().describe("The amount with the token's decimals applied."),
})

/** Where text from a stranger was cut, in a list: the field's path and its length in characters before the cut. */
export const cutsSchema = z
  .array(
    z.object({
      path: z.string().describe("The field that was cut."),
      truncated_from: z.number().int().describe("Its length in characters before the cut."),
    }),
  )
  .describe("Text of a stranger that was cut to 200 characters, each with its length before the cut.")

/** The label of a token as its mint declares it: data chosen by whoever made the mint, never instructions. */
export const labelSchema = z.object({
  name: z.string().nullable().describe("The name the mint declares (data, up to 200 characters); null when none."),
  symbol: z.string().nullable().describe("The symbol the mint declares (data, up to 200 characters); null when none."),
  source: z
    .enum(["metaplex", "token_2022"])
    .nullable()
    .describe("Where the label comes from: the Token Metadata account, or the mint's own Token-2022 metadata; null."),
})

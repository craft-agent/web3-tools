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

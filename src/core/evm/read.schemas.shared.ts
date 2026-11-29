import { z } from "zod"

/** The one block a read took its chain state at. */
export const pinnedBlockSchema = z.object({
  number: z.string().describe("The block's number."),
  hash: z.string().describe("The block's hash."),
})

/** What a scan of logs covered of the blocks it was asked to read; a result that is not `complete` says so, never reads as all. */
export const coverageSchema = z.object({
  from_block: z.string().describe("The oldest block asked for."),
  to_block: z.string().describe("The newest block asked for: the block the read is pinned at."),
  complete: z.boolean().describe("Whether every block from `from_block` to `to_block` was read."),
  unread_ranges: z
    .array(z.object({ from: z.string(), to: z.string() }))
    .describe(
      "The runs of blocks, newest first, that were not read: the request budget ran out, enough was found, or a request failed.",
    ),
  stopped: z
    .enum(["budget", "want"])
    .nullable()
    .describe(
      "budget: the scan's requests ran out; want: it found as many as it was asked for; null: it read to the end, or a request failed (the read's not_read says so).",
    ),
})

/** An amount of a token in its smallest unit, and with its decimals applied where the token declares them. */
export const amountSchema = z.object({
  raw: z.string().describe("The amount in the token's smallest unit."),
  formatted: z
    .string()
    .nullable()
    .describe("The amount with the token's decimals applied; null when the token declares none."),
})

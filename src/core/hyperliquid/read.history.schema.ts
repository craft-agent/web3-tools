import { z } from "zod"
import { HYPERLIQUID_NETWORK_KEYS } from "../chains/hyperliquid"
import { NEWER } from "./read.history"

/** How many entries of a summary's breakdown a result lists (funding by coin, ledger by type); the rest is counted. */
export const SUMMARY_LIST_CAP = 20

/** What `fills`, `payments` and `ledger` name besides their rows: the account, the window, the page and where the next one is. */
export const forwardPageSchema = z.object({
  network: z.enum(HYPERLIQUID_NETWORK_KEYS).describe("The network the history was read from."),
  address: z.string().describe("The address, in EIP-55 form."),
  window: z
    .object({ start: z.string(), end: z.string() })
    .describe(
      "What this call was asked to cover in total, ISO 8601 UTC with milliseconds: from `start` to `end`, both inclusive. With a `cursor` it is the same window, which the cursor holds.",
    ),
  page: z
    .object({ from: z.string(), to: z.string() })
    .nullable()
    .describe("The times of the first and the last row of the page; null when the page is empty."),
  next_cursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor`, with the same arguments and no `end`, to read the rows after this page, up to the window's end; null when the window is read to its end. Reading a whole window is following it until it is null. History pages forward, oldest first, unlike candles and funding.",
    ),
  newer: z
    .enum(NEWER)
    .describe(
      "Whether there is a newer page: `more` (`next_cursor` continues) or `end` (the window is read to its end: the venue's answer held fewer rows than any response it caps, so none are missing after the page). An answer that may have been cut by a cap is followed on, so the last page may be empty.",
    ),
})

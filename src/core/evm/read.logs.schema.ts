import { z } from "zod"
import { decodingSchema, lookupSchema, signaturesSchema } from "./read.decode.schema"
import { coverageSchema } from "./read.schemas.shared"

const eventSchema = z.object({
  block: z.string().describe("The number of the block that holds the log."),
  transaction: z.string().describe("The hash of the transaction that emitted it."),
  index: z.number().int().describe("The log's index in its block."),
  decoding: decodingSchema.describe(
    "How the log decoded: through the verified ABI (verified, which also covers the event signature given as `event`), a known standard, or a guess from a signature database that is to be checked; unknown names nothing.",
  ),
  signatures: signaturesSchema,
  topics: z.array(z.string()).optional().describe("unknown only: the log's topics."),
  data: z.string().optional().describe("unknown only: the log's data as 0x hex, cut at 1024 bytes."),
  truncated_from: z.number().int().optional().describe("data was cut: its length in bytes."),
})

/** The `logs` result of `web3_evm_read`. */
export const logsSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The contract whose logs were read, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  event: z
    .object({
      signature: z.string().nullable().describe("The canonical signature of the event given; null for a topic hash."),
      topic0: z.string().describe("The first topic the logs were filtered by."),
    })
    .nullable()
    .describe("The event the logs were filtered to; null when every event of the contract was read."),
  coverage: coverageSchema
    .extend({
      failure: z
        .string()
        .nullable()
        .describe("The failure that ended the scan, with the code; null when none did. The blocks it left are unread."),
    })
    .describe(
      "Which blocks were read. The events are only those found there: a range named unread, or a scan that stopped, is not an empty answer.",
    ),
  events: z.array(eventSchema).describe("The logs found, newest first, at most `limit`."),
  events_more: z
    .boolean()
    .describe(
      "The scan stopped at `limit` or found more than it: there may be older logs in the range (see coverage).",
    ),
  abi: z
    .object({ contract: lookupSchema, implementation: lookupSchema.nullable() })
    .describe("What the verified sources said of the contract, and of the implementation behind it, at `to_block`."),
})

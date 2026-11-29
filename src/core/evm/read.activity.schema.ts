import { z } from "zod"
import { coverageSchema } from "./read.schemas.shared"

/** The kinds of transfer an item can be. */
export const ACTIVITY_CATEGORIES = ["external", "internal", "erc20", "erc721", "erc1155"] as const

const itemSchema = z.object({
  hash: z.string().describe("The hash of the transaction that moved it."),
  block: z.string().describe("The block it landed in."),
  time: z
    .string()
    .nullable()
    .describe(
      "The block's time (ISO 8601, UTC); null where the source gives none (the logs, and chains Alchemy gives no times for).",
    ),
  category: z
    .enum(ACTIVITY_CATEGORIES)
    .describe(
      "external: a native transfer of a transaction; internal: a native transfer of a contract call; the rest are token standards.",
    ),
  direction: z.enum(["in", "out", "self"]).describe("Relative to the address: it received, it sent, or both."),
  from: z.string().nullable().describe("The sender, in checksum case."),
  to: z.string().nullable().describe("The recipient, in checksum case; null for a contract creation."),
  asset: z
    .object({
      address: z.string().nullable().describe("The token contract; null for the native coin."),
      symbol: z
        .string()
        .nullable()
        .describe(
          "The native coin's symbol, or the symbol the token declares or the index gives (data, chosen by its deployer); null when unknown.",
        ),
    })
    .describe("What moved."),
  amount: z
    .object({
      raw: z.string().describe("The amount in the asset's smallest unit (a count, for an ERC-1155)."),
      decimals: z
        .number()
        .int()
        .nullable()
        .describe("The token's decimals; null where it declares none, and for NFTs."),
      formatted: z
        .string()
        .nullable()
        .describe("The amount with the decimals applied; null when they are unknown: such an amount is only raw."),
    })
    .nullable()
    .describe("How much moved; null for an ERC-721, which moves one token, and where the source gives no value."),
  token_id: z.string().nullable().describe("An NFT's token id, in decimal; null for anything else."),
})

/** The `activity` result of `web3_evm_read`. */
export const activitySchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  source: z
    .enum(["alchemy_index", "transfer_logs"])
    .describe("Where the transfers come from: Alchemy's transfer index, or the Transfer logs of the last blocks."),
  items: z.array(itemSchema).describe("Transfers, newest first; at most `limit`."),
  items_omitted: z
    .number()
    .int()
    .describe(
      "Transfers read but neither listed nor reachable through `next_cursor`: only when more than `limit` of them sit in one block of a log scan.",
    ),
  next_cursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor` for the next older transfers; null when there are no more. Opaque: valid only with the same address and source.",
    ),
  coverage: coverageSchema
    .nullable()
    .describe(
      "transfer_logs: which blocks the scan read; older transfers are reached through `next_cursor`. null for the index.",
    ),
  zero_value_dropped: z
    .number()
    .int()
    .describe(
      "Zero-value token transfers into the address from others, which address poisoning sends; they are left out and counted.",
    ),
  not_read: z
    .array(z.string())
    .describe(
      "What was not read: internal and native transfers where the source gives none, block times, a direction or a scan that failed, token facts beyond the first 15.",
    ),
})

/** One transfer of an `activity` result. */
export type ActivityItem = z.output<typeof itemSchema>

import { z } from "zod"
import { TOP_PROGRAMS } from "./read.block.stats"

/** The `block` result of `web3_solana_read`. */
export const blockSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  slot: z.string().describe("The slot the block was produced in."),
  blockhash: z.string().describe("The block's hash."),
  parent_slot: z.string().describe("The slot of the block before it."),
  previous_blockhash: z.string().describe("The hash of the block before it."),
  block_height: z.string().nullable().describe("The block's height; null when the node gives none."),
  time: z.string().nullable().describe("When the block was made, as an ISO 8601 time in UTC; null when unknown."),
  timestamp: z.number().int().nullable().describe("The same time in seconds since the epoch."),
  leader: z
    .string()
    .nullable()
    .describe("The validator that produced the block: the account its fee reward went to; null when none is listed."),
  leader_reward: z.string().nullable().describe("The fee reward the leader got, in SOL; null when none is listed."),
  transactions: z.object({
    total: z.number().int().describe("Every transaction of the block."),
    vote: z.number().int().describe("Transactions that only call the Vote program."),
    non_vote: z.number().int().describe("The others."),
    failed: z.number().int().describe("Non-vote transactions that landed with an error."),
  }),
  fees: z
    .object({
      total: z.string().describe("What every transaction of the block paid, in SOL."),
      base: z.string().describe("The signature fee: 5000 lamports for each signature, in SOL."),
      priority: z.string().describe("The rest: the total less the base fee, in SOL."),
    })
    .describe("What the block's transactions paid, vote transactions included."),
  compute_units: z.number().int().describe("The compute units the block's transactions consumed."),
  programs_called: z
    .array(
      z.object({
        address: z.string(),
        name: z.string().nullable().describe("A program of the chain table's name; null for any other."),
        calls: z.number().int().describe("How many outer instructions of non-vote transactions call it."),
      }),
    )
    .describe(
      `Up to ${TOP_PROGRAMS} programs the most outer instructions of non-vote transactions call, ties by address.`,
    ),
  explorer: z.string().describe("The block's page on the cluster's block explorer."),
})

/** The block result as a value. */
export type BlockResult = z.output<typeof blockSchema>

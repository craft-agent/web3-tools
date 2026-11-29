import { z } from "zod"

/** The compute units the example transaction is capped at. */
export const EXAMPLE_COMPUTE_UNITS = 1000

/** What the example costs at one price. */
const costSchema = z.object({
  priority_fee_lamports: z.string().describe("The priority fee: ceil(compute units × price / 1e6), in lamports."),
  total_lamports: z
    .string()
    .nullable()
    .describe("The base fee and the priority fee, in lamports; null while the base fee is not read."),
  total: z.string().nullable().describe("The same in SOL; null while the base fee is not read."),
})

/** The `fees` result of `web3_solana_read`. */
export const feesSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  accounts: z
    .array(z.string())
    .describe("The accounts the priority fees are scoped to; empty for the cluster-wide figures."),
  priority_fee_micro_lamports: z
    .object({
      p25: z.string(),
      p50: z.string(),
      p75: z.string(),
      p90: z.string(),
      max: z.string(),
    })
    .nullable()
    .describe(
      "The price per compute unit, in micro-lamports as digits, that the node's recent slots took (nearest-rank percentiles over all of them, slots with no priority fee included as 0); null when the node listed none.",
    ),
  nonzero_share: z
    .number()
    .nullable()
    .describe("The share of those slots with a priority fee above 0, as a percentage to one decimal."),
  slots: z
    .object({ from: z.string(), to: z.string() })
    .nullable()
    .describe("The oldest and the newest slot the node listed."),
  base_fee_per_signature: z
    .object({
      lamports: z.string(),
      sol: z.string(),
    })
    .nullable()
    .describe(
      "What the cluster charges for a one-signature message, from `getFeeForMessage`; null when it was not read.",
    ),
  example: z
    .object({
      compute_units: z.number().int().describe("The compute unit limit the example assumes."),
      assumption: z.string(),
      p50: costSchema,
      p75: costSchema,
    })
    .nullable()
    .describe("A SOL transfer at the median and the 75th percentile price; null without recent priority fees."),
  not_read: z.array(z.string()).describe("What was not read, and why."),
})

/** The fees result as a value. */
export type FeesResult = z.output<typeof feesSchema>

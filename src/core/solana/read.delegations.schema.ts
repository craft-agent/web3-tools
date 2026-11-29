import { z } from "zod"
import { amountSchema, labelSchema, slotSummarySchema } from "./read.schemas.shared"

/** The most delegations a result lists. */
export const MAX_DELEGATIONS = 100

const itemSchema = z.object({
  account: z.string().describe("The token account that approved a delegate."),
  mint: z.string().describe("The token mint of the account."),
  label: labelSchema,
  delegate: z.string().describe("The address the account approved to move its tokens."),
  delegated: amountSchema.describe("What the delegate may still move, as the account records it."),
  balance: amountSchema.describe("What the account holds."),
  state: z.enum(["initialized", "frozen"]).describe("frozen: the mint's freeze authority froze the account."),
  associated: z
    .boolean()
    .describe(
      "Whether the account is the owner's associated token account for the mint under its token program. web3_solana_revoke revokes the delegate of that account only, of a wallet it can sign for; a delegate on any other token account of the wallet is not covered.",
    ),
})

/** The `delegations` result of `web3_solana_read`. */
export const delegationsSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  owner: z.string().describe("The owner's address."),
  slot: slotSummarySchema.describe("The slot of the token accounts: the read's own."),
  items: z
    .array(itemSchema)
    .describe(
      `Token accounts of the owner with a delegate, ordered by mint and then account, at most ${MAX_DELEGATIONS}; the latest cannot be told, since a node keeps no history.`,
    ),
  omitted: z.number().int().describe(`Delegations beyond the ${MAX_DELEGATIONS} listed.`),
  not_read: z.array(z.string()).describe("What was not read, and why: a failed lookup is never an answer."),
})

/** The `delegations` result as a value. */
export type DelegationsResult = z.output<typeof delegationsSchema>

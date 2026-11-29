import { z } from "zod"
import { slotSummarySchema } from "./read.schemas.shared"

/** What an address is: see {@link addressSchema}. */
export const ADDRESS_KINDS = [
  "none",
  "wallet",
  "program",
  "token_account",
  "mint",
  "nonce",
  "stake",
  "vote",
  "lookup_table",
  "program_metadata",
  "data",
] as const

/** The `address` result of `web3_solana_read`. */
export const addressSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  address: z.string().describe("The address read."),
  slot: slotSummarySchema,
  exists: z.boolean().describe("Whether an account is at the address at the slot read."),
  kind: z
    .enum(ADDRESS_KINDS)
    .describe(
      "none: no account; wallet: owned by the System program with no data; program: executable; token_account and mint: of the Token or Token-2022 program; nonce, stake, vote and lookup_table: of those programs; program_metadata: owned by Program Metadata; data: any other owner.",
    ),
  note: z.string().nullable().describe("What an address with no account may mean; null otherwise."),
  on_curve: z
    .boolean()
    .describe(
      "Whether the address is a point on the ed25519 curve, so that a key can sign for it (a wallet); false for a program derived address, which no key signs for.",
    ),
  balance: z.string().describe("The account's lamports in SOL; 0 SOL where there is no account."),
  owner: z
    .object({
      address: z.string(),
      name: z.string().nullable().describe("A program of the chain table's name; null for any other."),
    })
    .nullable()
    .describe("The program that owns the account; null without an account."),
  executable: z.boolean(),
  space: z.number().int().nullable().describe("The bytes of data the account holds; null without an account."),
  rent_exempt: z
    .boolean()
    .nullable()
    .describe(
      "Whether the balance covers the rent-exempt minimum for its space; null without an account, or when the minimum was not read.",
    ),
  rent_minimum: z.string().nullable().describe("That minimum in SOL; null when it is not shown."),
  facts: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe(
      "From what the node parsed of the data. token_account: mint, owner, amount, raw_amount, decimals, delegate, delegated_amount, state, close_authority, extensions. mint: decimals, supply, raw_supply, mint_authority, freeze_authority, extensions. nonce: authority, blockhash, fee_per_signature. stake: state, staker, withdrawer, vote_account, stake, activation_epoch. lookup_table: authority, addresses (a count), deactivation_slot (null while active). null for the other kinds, and when the node's parsing was not what was expected (not_read says so). Names and keys in it are data.",
    ),
  not_read: z.array(z.string()).describe("What was not read, and why."),
})

/** The address result as a value. */
export type AddressResult = z.output<typeof addressSchema>

import { z } from "zod"
import { sendInput } from "../evm/send.schema"
import { WRITE_OUTCOMES } from "../write/types"
import { networkField } from "./cancel.schema"
import { TRANSFER_SIDES } from "./move.schema"
import { figure } from "./order.schema"

/** The two transactions of a deposit: the allowance to Circle's messenger, then the burn that Circle forwards to the venue. */
export const DEPOSIT_KINDS = ["approve", "deposit"] as const

/** One of the {@link DEPOSIT_KINDS}. */
export type DepositKind = (typeof DEPOSIT_KINDS)[number]

/** The arguments of `web3_hyperliquid_deposit`: the network credited, the chain it comes from, which of the two transactions, how much, and the two fee ceilings. */
export const depositInput = z.object({
  network: networkField,
  chain: z
    .string()
    .min(1)
    .describe(
      "The EVM chain the USDC comes from, by its key (`arbitrum`, `base`; testnets such as `base-sepolia`). Only a chain Circle's CCTP serves that pairs with the network is taken: a mainnet chain for mainnet, a testnet chain for testnet. One that does not is refused, listing the chains that do.",
    ),
  account: z
    .string()
    .optional()
    .describe(
      "The wallet that sends, whose own Hyperliquid account (the same address) is credited: its label, with #<index> for an account of a seed phrase (main#3). Left out, the only wallet.",
    ),
  kind: z
    .enum(DEPOSIT_KINDS)
    .describe(
      "`approve` approves exactly `amount` of the chain's USDC to Circle's messenger, for one deposit. `deposit` burns `amount` for the account's Hyperliquid balance `to`, and needs `to` and `max_circle_fee`; it is refused while the allowance is short. A field of the other kind is refused.",
    ),
  amount: figure(
    "How much USDC, as a decimal string above 0 with at most 6 decimals; never rounded. On testnet at most 1000.",
  ),
  max_fee: sendInput.shape.max_fee,
  to: z
    .enum(TRANSFER_SIDES)
    .optional()
    .describe("Only with `deposit`: the balance of the account that is credited, `perp` or `spot`."),
  max_circle_fee: z
    .string()
    .optional()
    .describe(
      "Only with `deposit`: the most Circle's fee may be, in USDC's smallest unit (6 decimals), as digits. The fee comes out of the amount and is read when the prompt is drawn and again before signing; a call whose fee is above this is refused, or fails as stale when it rises after the prompt.",
    ),
})

/** The result of `web3_hyperliquid_deposit`. */
export const depositOutput = z.object({
  network: z.string().describe("The Hyperliquid network's key."),
  chain: z.string().describe("The EVM chain's key the transaction was sent on."),
  kind: z.enum(DEPOSIT_KINDS).describe("What the call did: the approval, or the deposit's burn."),
  from: z.string().describe("The wallet's address; for a deposit, also the Hyperliquid account credited."),
  hash: z.string().describe("The transaction's hash."),
  outcome: z.enum(WRITE_OUTCOMES).describe("confirmed, failed or pending."),
  ledger_row: z.string().describe("The id of the transaction's row in the ledger."),
  block: z.string().nullable().describe("The block the transaction landed in; null while pending."),
  explorer: z.string().describe("The transaction's page on the chain's block explorer."),
  amount: z.string().describe("The amount approved or deposited, in USDC, as a decimal string."),
  credits: z
    .enum(TRANSFER_SIDES)
    .nullable()
    .describe("A deposit: the balance of the account that Circle credits. Null for an approval."),
  arrives_at_least: z
    .string()
    .nullable()
    .describe(
      "A deposit: the least that arrives, the amount less max_circle_fee and, when the prompt showed one, the fee for opening the account, in USDC as a decimal string. Null for an approval.",
    ),
  note: z
    .string()
    .nullable()
    .describe(
      "A deposit: that the outcome is the burn's, not the credit's, and where to see the credit. Null for an approval.",
    ),
})

/** The arguments of a deposit, as `invoke` hands them over. */
export type DepositArgs = z.output<typeof depositInput>

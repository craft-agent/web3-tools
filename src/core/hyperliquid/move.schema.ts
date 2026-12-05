import { z } from "zod"
import { networkField } from "./cancel.schema"
import { figure } from "./order.schema"
import type { VenueOutcome } from "./write.driver"
import { MOVE_KINDS } from "./write.moves"

/** The balances of an account a transfer moves USDC between, by the venue's names. */
export const TRANSFER_SIDES = ["perp", "spot"] as const

/** One of the {@link TRANSFER_SIDES}. */
export type TransferSide = (typeof TRANSFER_SIDES)[number]

/** How a call stands: the venue took the move, or said nothing that could be read. The venue's refusal fails the call. */
export const MOVE_OUTCOMES = ["confirmed", "unknown"] as const satisfies readonly VenueOutcome[]

/** The arguments of `web3_hyperliquid_move`: whose funds, which kind of move, how much, and where to. */
export const moveInput = z.object({
  network: networkField,
  account: z
    .string()
    .optional()
    .describe(
      "The wallet whose funds move: its label, with #<index> for an account of a seed phrase (main#3). Left out, the only wallet.",
    ),
  kind: z
    .enum(MOVE_KINDS)
    .describe(
      "`withdraw` sends USDC to an EVM chain, from `chain`, `to`, `amount` and `max_fee`. `send` sends USDC or a spot token to another Hyperliquid account, from `to`, `amount` and optionally `token`. `transfer` moves USDC between the account's own spot and perp balances, from `to` and `amount`. A field of another kind is refused.",
    ),
  amount: figure(
    "How much, as a decimal string above 0 in USDC, or in the token's units for a `send` of `token`; never rounded. A withdrawal's and a transfer's has at most 6 decimals, a send's at most the token's own decimals and 8.",
  ),
  chain: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Only with `withdraw`: the EVM chain USDC goes to, by its key (`arbitrum`, `base`; testnets such as `base-sepolia`). Only a chain Circle's CCTP serves that pairs with the network is taken: a mainnet chain for mainnet, a testnet chain for testnet. One that does not is refused, listing the chains that do.",
    ),
  to: z
    .string()
    .min(1)
    .optional()
    .describe(
      "With `withdraw`, the recipient on `chain`: a 0x address, never an ENS name. With `send`, the destination's Hyperliquid account: a 0x address, never the wallet itself, the zero address or the venue's old bridge. With `transfer`, the balance the USDC moves to: `perp` or `spot`.",
    ),
  max_fee: z
    .string()
    .optional()
    .describe(
      "Only with `withdraw`: the most Circle's forwarding fee may be, in USDC's smallest unit (6 decimals), as digits. The fee comes out of the amount and is read when the prompt is drawn and again before signing; a call whose fee is above this is refused, or fails as stale when it rises after the prompt.",
    ),
  token: z
    .string()
    .optional()
    .describe(
      "Only with `send`: the spot token's id, `0x` and 32 lower case hex digits, as web3_hyperliquid_read method spots lists it; never its name, which a deployer can reuse. Left out, the venue's USDC (token 0). A token the spot listing does not hold is not found.",
    ),
})

/** The result of `web3_hyperliquid_move`. */
export const moveOutput = z.object({
  network: z.string().describe("The network's key."),
  account: z.string().describe("The wallet's address, whose funds moved."),
  kind: z.enum(MOVE_KINDS).describe("What the call did: a withdrawal, a send or a transfer."),
  hash: z.string().describe("The hash of the signed action, which the action is known by."),
  ledger_row: z.string().describe("The id of the move's row in the ledger."),
  outcome: z
    .enum(MOVE_OUTCOMES)
    .describe(
      "confirmed: the venue took the move. unknown: no answer could be read, so the move may have been taken (see note).",
    ),
  arrives: z
    .string()
    .nullable()
    .describe(
      "A withdrawal: the USDC that reaches the recipient, the amount less the forwarding fee read when the prompt was drawn, as a decimal string; the venue's own cent for running the burn is not in it. Null for any other kind.",
    ),
  note: z.string().nullable().describe("What to do when outcome is unknown; otherwise null."),
})

/** The arguments of a move, as `invoke` hands them over. */
export type MoveArgs = z.output<typeof moveInput>

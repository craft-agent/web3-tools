import type { z } from "zod"
import type { BuiltDeposit } from "./deposit.build"
import type { depositOutput } from "./deposit.schema"
import { formatUsdc } from "./usdc"

/** What a deposit's result says of the credit, which this tool does not wait for. */
const DEPOSIT_NOTE =
  "The transaction landing is the burn of the USDC on the source chain, not the credit. Circle then forwards it to the Hyperliquid account, usually within a minute or two, and nothing here waits for that: web3_hyperliquid_read (methods ledger and account) on this network shows the credit."

type DepositSummary = Pick<z.input<typeof depositOutput>, "amount" | "credits" | "arrives_at_least" | "note">

/**
 * What the result says of the amount and the credit: for a deposit the balance credited, the least that arrives (the
 * amount less `max_circle_fee` and, when the prompt showed one, the fee for opening the account) and the fixed note;
 * for an approval none of them.
 */
export function depositSummaryOf({ credits, amount, maxCircleFee, opening }: BuiltDeposit): DepositSummary {
  const shown = formatUsdc(amount)
  if (credits === null) return { amount: shown, credits: null, arrives_at_least: null, note: null }
  const least = amount - maxCircleFee - (opening ?? 0n)
  return { amount: shown, credits, arrives_at_least: formatUsdc(least), note: DEPOSIT_NOTE }
}

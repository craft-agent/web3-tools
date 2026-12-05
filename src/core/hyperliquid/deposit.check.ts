import { readDepositFee } from "../cctp/deposit-fee"
import { readOpeningFee } from "../cctp/opening-fee"
import { declaredSymbol, erc20Balance, promptSymbol } from "../evm/reads"
import { erc20Allowance } from "../evm/reads.approval"
import { checkNativeBalance, FEE_ONLY_FUNDS } from "../evm/send.gate"
import type { DepositEnv, DepositPlan } from "./deposit.plan"
import { readHasAccount } from "./move.funds"
import { refusal } from "./order.refusal"
import { usd } from "./usdc"

/** What a deposit's prompt shows that the chain and the venue answered: the symbol the USDC declares, and what opening the account costs when it has none. */
export type DepositFacts = {
  /** The symbol the USDC declares, when a prompt may show it. */
  symbol: string | null
  /** What opening the account takes out of what arrives, in USDC's smallest unit; `null` when the account exists, when opening it costs nothing, and for an approval. */
  opening: bigint | null
}

/**
 * The allowance to Circle's messenger against the amount: an approval is refused when it already covers it (and says
 * the deposit can run), a deposit while it is short (and names the approval to run first).
 */
function checkAllowance({ kind, amount, sender, route, spender }: DepositPlan, allowance: bigint): void {
  const messenger = `Circle's CCTP TokenMessengerV2 (${spender})`
  if (kind === "approve" && allowance >= amount) {
    throw refusal(
      `${sender.address} already allows ${messenger} to spend at least ${usd(amount)} of its USDC on ${route.chain.name}, so no approval is needed: the deposit of ${usd(amount)} can run.`,
    )
  }
  if (kind === "deposit" && allowance < amount) {
    throw refusal(
      `${sender.address} allows ${messenger} to spend less than ${usd(amount)} of its USDC on ${route.chain.name}, which the deposit burns. Run kind approve for the same amount, ${usd(amount)}, first, and the deposit once it has landed.`,
    )
  }
}

/**
 * Reads the account on `network` against the testnet rule and the opening fee. On testnet the account must exist on
 * mainnet too, which is the one read a testnet call makes of it; an account missing on the network credited is opened
 * by the deposit, which takes the fee out of what arrives, so an amount that does not exceed both ceilings is refused.
 * A fee of nothing, which is what the deposit wallet answers when the venue charges the opening elsewhere, is no fact.
 */
async function checkAccount(plan: DepositPlan, env: DepositEnv): Promise<bigint | null> {
  const { network, sender, amount, maxCircleFee } = plan
  if (network.testnet && !(await readHasAccount(env.mainnet, sender.address))) {
    throw refusal(
      `${sender.address} has no account on Hyperliquid mainnet, and Circle's testnet forwards a deposit only to an address that has an account on mainnet: the burn would go through and nothing would arrive. Open the account on mainnet first, or deposit from another wallet.`,
    )
  }
  if (await readHasAccount(env.venue, sender.address)) return null
  const opening = await readOpeningFee(network.key, env.rpc)
  if (opening === 0n) return null
  if (amount <= maxCircleFee + opening) {
    throw refusal(
      `${sender.address} has no account on ${network.name} yet, so the deposit opens it, which takes ${usd(opening)} out of what arrives beside Circle's fee of at most ${usd(maxCircleFee)}, and the amount ${usd(amount)} is not more than both, so nothing would arrive. Deposit more.`,
    )
  }
  return opening
}

/**
 * Reads what the call relies on and refuses what cannot work, in this order: the allowance to Circle's messenger, the
 * USDC the wallet holds, Circle's quote for a fast transfer against `max_circle_fee`, and the account (see
 * `checkAccount`). A read that fails stops the call; it is never taken for "none". Nothing is signed or sent.
 */
export async function checkDeposit(plan: DepositPlan, env: DepositEnv): Promise<DepositFacts> {
  const { client, network, route } = env
  const { kind, amount, maxCircleFee, sender, spender } = plan
  checkAllowance(plan, await erc20Allowance(client, route.usdc, sender.address, spender))
  const held = await erc20Balance(client, route.usdc, sender.address)
  if (held < amount) {
    throw refusal(
      `${sender.address} holds ${usd(held)} on ${route.chain.name}, less than the ${usd(amount)} to ${kind === "approve" ? "approve" : "deposit"}. Use a smaller amount.`,
    )
  }
  const symbol = promptSymbol(await declaredSymbol(client, route.usdc))
  if (kind === "approve") return { symbol, opening: null }
  const fee = await readDepositFee(network.key, route.domain, amount, env.rpc)
  if (fee > maxCircleFee) {
    throw refusal(
      `Circle's fee for a fast transfer of ${usd(amount)} from ${route.chain.name} to ${network.name} is ${usd(fee)} (${fee} in USDC's smallest unit), more than max_circle_fee, ${usd(maxCircleFee)} (${maxCircleFee}). Raise max_circle_fee, or try again later.`,
    )
  }
  return { symbol, opening: await checkAccount(plan, env) }
}

/** Refuses, as `invalid_argument`, a wallet whose native balance cannot cover `max_fee`. */
export function checkDepositFunds(env: DepositEnv, { sender, maxFee }: DepositPlan): Promise<void> {
  return checkNativeBalance(env, sender.address, maxFee, FEE_ONLY_FUNDS)
}

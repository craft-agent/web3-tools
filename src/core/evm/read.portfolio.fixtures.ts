import { ALCHEMY_KEY_VARIABLE, COINGECKO_KEY_VARIABLE } from "../rpc/providers"
import { HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { setupRead } from "./read.fixtures"
import type { FakeEvmChain } from "./testing"
import type { FakeServices } from "./testing.services"

export const ETHER = 10n ** 18n

/** Tokens the portfolio tests hold: a stable coin, a major, one CoinGecko does not list, a spam one, and one held none of. */
export const STABLE = TOKEN_ADDRESS
export const MAJOR = IMPLEMENTATION_ADDRESS
export const UNLISTED = "0x3333333333333333333333333333333333333333"
export const SPAM = "0x4444444444444444444444444444444444444444"
export const EMPTIED = "0x5555555555555555555555555555555555555555"

/** The wallet the portfolio tests are about. */
export const OWNER = HOLDER_ADDRESS

/** The environment in which a chain is read through Alchemy and CoinGecko is asked with a key. */
export const INDEXED_ENV = { [ALCHEMY_KEY_VARIABLE]: "alchemy-secret", [COINGECKO_KEY_VARIABLE]: "coingecko-secret" }

/** The environment in which a chain is read through Alchemy and CoinGecko is asked without a key. */
export const KEYLESS_ENV = { [ALCHEMY_KEY_VARIABLE]: "alchemy-secret" }

/** The environment in which a chain is read through its public endpoint and CoinGecko is asked with a key. */
export const PUBLIC_ENV = { [COINGECKO_KEY_VARIABLE]: "coingecko-secret" }

/** A rig for `portfolio`: `read` returns the result. */
export function setupPortfolio(chain = "ethereum", env: Record<string, string> = INDEXED_ENV) {
  const rig = setupRead(chain, env)
  return {
    ...rig,
    read: async (args: Record<string, unknown>) =>
      (await rig.call({ method: "portfolio", address: OWNER, ...args })).portfolio!,
  }
}

/** Gives `OWNER` 2 of the native coin and the tokens above, and prices them (the coin at 2000, the stable coin at 1, the major at 2000). */
export function fund(fake: FakeEvmChain, services: FakeServices): void {
  fake.setBalance(OWNER, 2n * ETHER)
  fake.addErc20(STABLE, { symbol: "USDT", decimals: 6, balances: { [OWNER]: 1_000_000_000n } })
  fake.addErc20(MAJOR, { symbol: "WETH", decimals: 18, balances: { [OWNER]: ETHER + ETHER / 2n } })
  fake.addErc20(UNLISTED, { symbol: "NEW", decimals: 18, balances: { [OWNER]: 5n * ETHER } })
  fake.addErc20(SPAM, { symbol: "FREE-AIRDROP", decimals: 18, balances: { [OWNER]: 10n ** 24n } })
  fake.addErc20(EMPTIED, { symbol: "OLD", decimals: 18 })
  services.coingecko.addCoin("ethereum", { usd: 2000 })
  services.coingecko.addToken("ethereum", STABLE, { usd: 1 })
  services.coingecko.addToken("ethereum", MAJOR, { usd: 2000 })
}

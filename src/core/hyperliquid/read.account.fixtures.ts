import type { FetchLike } from "../http/transport"
import { invoke } from "../tool"
import { defineHyperliquidRead } from "./read"
import type { AccountResult } from "./read.account.schema"
import { ADDRESSES } from "./read.dexs.fixtures"
import { readRig } from "./read.fixtures"
import type { OrdersResult } from "./read.orders.schema"
import { FakeVenue, type FakeAccount } from "./testing"

const CTX = { cwd: process.cwd() }

/** The address the tests read, in the lower case the venue writes and the EIP-55 form a result gives. */
export const ME = ADDRESSES.first

/** Another address, for a master, an agent's account and an address nothing is set up for. */
export const OTHER = ADDRESSES.second

/** What a default call of `account` asks of the venue, with the request types sorted. */
export const ACCOUNT_REQUEST_TYPES = [
  "clearinghouseState",
  "perpDexs",
  "spotClearinghouseState",
  "userAbstraction",
  "userFees",
  "userRole",
]

/** The fake with the read tool on it, and `account` and `orders` as the tool answers them for the address `ME` unless told. */
export function accountRig() {
  const rig = readRig()
  return {
    ...rig,
    account: async (args: Record<string, unknown> = {}): Promise<AccountResult> =>
      (await rig.call("account", { address: ME.shown, ...args })).account!,
    orders: async (args: Record<string, unknown> = {}): Promise<OrdersResult> =>
      (await rig.call("orders", { address: ME.shown, ...args })).orders!,
  }
}

/**
 * The tool on a fake whose `fetch` `wrap` may change, for what the fake cannot do: answering one dex's state alone
 * (it answers by request type), and watching the requests in flight. `account` reads `ME` on mainnet.
 */
export function wrappedRig(wrap: (fetch: FetchLike, fake: FakeVenue) => FetchLike) {
  const fake = new FakeVenue()
  const tool = defineHyperliquidRead({ fetch: wrap(fake.fetch, fake), env: {}, now: () => fake.now })
  const call = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    invoke(
      tool,
      { method: "account", network: "mainnet", address: ME.shown, ...args },
      signal ? { ...CTX, signal } : CTX,
    )
  return { fake, tool, call, account: async (args: Record<string, unknown> = {}) => (await call(args)).account! }
}

/** A `wrap` for {@link wrappedRig} that answers the `clearinghouseState` of the dex `dex` names (`null` for the own dex) with `respond`. */
export function interceptState(dex: string | null, respond: (fake: FakeVenue) => Response) {
  return (fetch: FetchLike, fake: FakeVenue): FetchLike =>
    async (url, init) => {
      const body = JSON.parse(String(init.body)) as { type?: string; dex?: string }
      const isTarget = body.type === "clearinghouseState" && (body.dex ?? null) === dex
      return isTarget ? respond(fake) : fetch(url, init)
    }
}

/**
 * Mainnet's builder dexs as the tests of `account` use them: `xyz` with GOLD and SILVER, `abc` with OIL, and `pqr`
 * with nothing listed, so each dex has a prefix to hold positions under.
 */
export function populateDexs(fake: FakeVenue): FakeVenue {
  fake.mainnet
    .addDex({ name: "xyz", markets: ["GOLD", "SILVER"] })
    .addDex({ name: "abc", markets: ["OIL"] })
    .addDex({ name: "pqr" })
  return fake
}

/**
 * The account `ME` as a typical one: spot balances of USDC, HYPE and an empty token, a long and a short on the own
 * dex, an isolated long on `xyz`, nothing on `abc`, and a rebate for adding liquidity.
 */
export function standardAccount(fake: FakeVenue): FakeAccount {
  fake.mainnet.addToken({ name: "HYPE", index: 150 }).addToken({ name: "EMPTY", index: 9 })
  return fake.mainnet
    .account(ME.lower)
    .setFees({ userAddRate: "-0.00002", activeReferralDiscount: "0.04" })
    .addBalance("USDC", { total: "1000.50", hold: "250.25", entryNtl: "0.0" })
    .addBalance("HYPE", { total: "12.5", entryNtl: "300.0" })
    .addBalance("EMPTY", { total: "0.0" })
    .setPerpState(null, { accountValue: "5000.0", withdrawable: "4000.0", rawUsd: "-100.0" })
    .addPosition("BTC", {
      size: "0.5",
      entry: "60000.0",
      value: "31000.0",
      pnl: "500.0",
      roe: "0.0525",
      liquidation: "45000.5",
      funding: { allTime: "-12.5", sinceOpen: "3.0", sinceChange: "1.5" },
    })
    .addPosition("ETH", { size: "-2.0", value: "6000.0", marginUsed: "300.0" })
    .setPerpState("xyz", { accountValue: "200.0", withdrawable: "50.0" })
    .addPosition("xyz:GOLD", {
      size: "1.5",
      leverage: { type: "isolated", value: 5, rawUsd: "-250.0" },
      marginUsed: "250.0",
    })
}

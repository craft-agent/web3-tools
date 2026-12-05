import { describe, expect, test } from "bun:test"
import { isAbortError } from "../errors"
import { shown } from "../http/client.fixtures"
import { rejection, toolError } from "../rpc/client.fixtures"
import { untilAborted } from "../rpc/testing"
import { ME, accountRig, standardAccount, wrappedRig } from "./read.account.fixtures"

const RATE_LIMIT = { status: 429, headers: { "retry-after": "5" } }
const MAINNET_RATE_LIMITED = "rate_limited: Hyperliquid is rate limiting calls (retry after 5 s)."

describe("account survives a role or fees that cannot be read", () => {
  test("a role that fails is null with the reason, and the rest of the result is intact", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    fake.inject("mainnet", "userRole", RATE_LIMIT)
    const result = await account()

    expect(result.role).toBeNull()
    expect(result.notes).toEqual([])
    expect(result.fees).not.toBeNull()
    expect(result.balances).toHaveLength(2)
    expect(result.perps).toHaveLength(1)
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[1]).toContain("`role`")
    expect(result.not_read[1]).toContain(MAINNET_RATE_LIMITED)
  })

  test("a role that fails with HTTP 500 gives the status as the reason", async () => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower)
    fake.inject("mainnet", "userRole", { status: 500, body: null })
    const result = await account()

    expect(result.role).toBeNull()
    expect(result.not_read[1]).toContain("upstream_error: Hyperliquid answered HTTP 500.")
  })

  test("a sub-account without its master, an agent without its account and a role of the wrong shape are not read", async () => {
    const answers = [
      { role: "subAccount" },
      { role: "agent", data: {} },
      { role: "subAccount", data: { master: "0x12" } },
      { role: 7 },
      "user",
      null,
    ]
    for (const json of answers) {
      const { fake, account } = accountRig()
      fake.inject("mainnet", "userRole", { json })
      const result = await account()

      expect(result.role).toBeNull()
      expect(result.not_read[1]).toContain("upstream_error: Hyperliquid answered an unexpected account role.")
    }
  })

  test("fees that fail are null with the reason, and the rest is intact", async () => {
    const { fake, account } = accountRig()
    standardAccount(fake)
    fake.inject("mainnet", "userFees", RATE_LIMIT)
    const result = await account()

    expect(result.fees).toBeNull()
    expect(result.role).toMatchObject({ kind: "user" })
    expect(result.balances).toHaveLength(2)
    expect(result.not_read).toHaveLength(2)
    expect(result.not_read[1]).toContain("`fees`")
    expect(result.not_read[1]).toContain(MAINNET_RATE_LIMITED)
  })

  test("fees of the wrong shape are null, never zero rates", async () => {
    const base = { userCrossRate: "0.1", userAddRate: "0.1", userSpotCrossRate: "0.1", userSpotAddRate: "0.1" }
    const answers = [
      {},
      { ...base },
      { ...base, activeReferralDiscount: "0", feeSchedule: {}, dailyUserVlm: [] },
      { ...base, activeReferralDiscount: "x", feeSchedule: {}, dailyUserVlm: [] },
      [],
    ]

    for (const json of answers) {
      const { account, fake } = accountRig()
      fake.inject("mainnet", "userFees", { json })
      const result = await account()

      expect(result.fees).toBeNull()
      expect(result.not_read[1]).toContain("upstream_error: Hyperliquid answered an unexpected list of fee rates.")
    }
  })

  test("a day's volume that is no decimal makes the fees not read", async () => {
    const { fake, account } = accountRig()
    const fees = fake.mainnet.account(ME.lower).feesAnswer(fake.now) as { dailyUserVlm: { userCross: string }[] }
    fees.dailyUserVlm[3]!.userCross = "12,5"
    fake.inject("mainnet", "userFees", { json: fees })

    expect((await account()).fees).toBeNull()
  })

  test("a role and fees that both fail are both named", async () => {
    const { fake, account } = accountRig()
    fake.inject("mainnet", "userRole", RATE_LIMIT).inject("mainnet", "userFees", RATE_LIMIT)
    const result = await account()

    expect([result.role, result.fees]).toEqual([null, null])
    expect(result.not_read).toHaveLength(3)
    expect(result.mode.value).toBe("default")
  })
})

describe("account fails when a read it cannot do without fails", () => {
  const needed = ["userAbstraction", "spotClearinghouseState", "perpDexs", "clearinghouseState"] as const

  test.each(needed)("%s rate limited is rate_limited, and names the network", async (type) => {
    for (const [network, name] of [
      ["mainnet", "Hyperliquid"],
      ["testnet", "Hyperliquid testnet"],
    ] as const) {
      const { fake, call } = accountRig()
      fake.inject(network, type, RATE_LIMIT)
      const error = await toolError(call("account", { address: ME.shown, network }))

      expect(error.code).toBe("rate_limited")
      expect(error.message).toBe(`${name} is rate limiting calls (retry after 5 s).`)
    }
  })

  test.each([
    ["userAbstraction", "an object", {}, "account mode"],
    ["userAbstraction", "null", null, "account mode"],
    ["userAbstraction", "a number", 7, "account mode"],
    ["spotClearinghouseState", "no balances", {}, "list of spot balances"],
    ["spotClearinghouseState", "a list", [], "list of spot balances"],
    [
      "spotClearinghouseState",
      "a balance with no total",
      { balances: [{ coin: "USDC", hold: "0", entryNtl: "0" }] },
      "list of spot balances",
    ],
    [
      "spotClearinghouseState",
      "a total that is no decimal",
      { balances: [{ coin: "USDC", total: "1e3", hold: "0", entryNtl: "0" }] },
      "list of spot balances",
    ],
    ["perpDexs", "an empty list", [], "list of dexs"],
    ["clearinghouseState", "an object without a summary", {}, "perp account state"],
    ["clearinghouseState", "null", null, "perp account state"],
  ] as const)("%s answering %s is upstream_error, never an empty account", async (type, _label, json, what) => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", type, { json })
    const error = await toolError(call("account", { address: ME.shown }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe(`Hyperliquid answered an unexpected ${what}.`)
  })

  test("two dexs of one name are unexpected, since a state could not be told to belong to either", async () => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "perpDexs", {
      json: [null, ...[1, 2].map(() => ({ name: "abc", fullName: "A", deployer: ME.lower }))],
    })
    const error = await toolError(call("account", { address: ME.shown }))

    expect(error.message).toBe("Hyperliquid answered an unexpected list of dexs.")
  })

  test("HTTP 500 is upstream_error, whatever it carries, and the venue's URL is never shown", async () => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "spotClearinghouseState", { status: 500, body: "internal details" })
    const error = await toolError(call("account", { address: ME.shown }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered HTTP 500.")
    for (const leaked of ["api.hyperliquid", "https://", "/info", "internal details"]) {
      expect(shown(error)).not.toContain(leaked)
    }
  })

  test("a needed read that fails fails the call even when the optional reads fail too", async () => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "userRole", RATE_LIMIT).inject("mainnet", "spotClearinghouseState", { status: 500 })
    const error = await toolError(call("account", { address: ME.shown }))

    expect(error.message).toBe("Hyperliquid answered HTTP 500.")
  })

  test("a failed read is not retried: every request type is made once", async () => {
    const { fake, call } = accountRig()
    fake.inject("mainnet", "userFees", RATE_LIMIT).inject("mainnet", "spotClearinghouseState", RATE_LIMIT)
    await toolError(call("account", { address: ME.shown }))

    expect(fake.requests.filter((request) => request.type === "userFees")).toHaveLength(1)
    expect(fake.requests.filter((request) => request.type === "spotClearinghouseState")).toHaveLength(1)
  })
})

describe("account and cancellation", () => {
  test("a call cancelled before it starts throws and asks nothing", async () => {
    const { fake, call } = wrappedRig((fetch) => fetch)
    const controller = new AbortController()
    controller.abort()
    const error = await rejection(call({}, controller.signal))

    expect(isAbortError(error)).toBe(true)
    expect(fake.requests).toHaveLength(0)
  })

  test("a role read that is cancelled throws, and is not read as a failed role", async () => {
    const { fake, call } = wrappedRig((fetch) => fetch)
    fake.inject("mainnet", "userRole", "timeout")
    const controller = new AbortController()
    const pending = rejection(call({}, controller.signal))
    controller.abort()

    expect(isAbortError(await pending)).toBe(true)
  })

  test("a builder dex read that is cancelled throws, and is not named as a dex not read", async () => {
    const { fake, call } = wrappedRig((fetch) => (url, init) => {
      const dex = (JSON.parse(String(init.body)) as { dex?: string }).dex
      return dex === undefined ? fetch(url, init) : untilAborted(new Promise<Response>(() => {}), init.signal)
    })
    fake.mainnet.addDex({ name: "abc", markets: ["OIL"] })
    const controller = new AbortController()
    const pending = rejection(call({}, controller.signal))
    await new Promise((resolve) => setImmediate(resolve))
    controller.abort()

    expect(isAbortError(await pending)).toBe(true)
  })
})

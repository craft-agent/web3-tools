import { describe, expect, test } from "bun:test"
import { ME, OTHER, accountRig, populateDexs, standardAccount } from "./read.account.fixtures"

describe("account of a unified account", () => {
  test("gives no account value or withdrawable for a dex, keeps positions and margin used, and says what the balance is", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    standardAccount(fake).setMode("unifiedAccount")
    const result = await account()

    expect(result.mode).toEqual({ value: "unified_account", unified: true })
    expect(result.notes).toHaveLength(1)
    expect(result.notes[0]).toContain("one balance per asset for spot and every perp dex")
    expect(result.notes[0]).toContain("no dex's account value or withdrawable is given")
    for (const perp of result.perps) {
      expect(perp.account_value).toBeNull()
      expect(perp.withdrawable).toBeNull()
      expect(perp.cross.account_value).toBeNull()
    }
    expect(result.perps[0]).toMatchObject({ margin_used: "400.00", position_notional: "37000.00" })
    expect(result.perps[0]?.positions).toHaveLength(2)
    expect(result.balances).toHaveLength(2)
  })

  test("portfolio margin is unified too, and a discontinued or unknown mode is not", async () => {
    const modes = [
      ["portfolioMargin", "portfolio_margin", true],
      ["dexAbstraction", "dex_abstraction", false],
      ["disabled", "disabled", false],
      ["unified_account", "unified_account", false],
      ["somethingNew", "somethingNew", false],
    ] as const
    for (const [word, value, unified] of modes) {
      const { fake, account } = accountRig()
      fake.mainnet.account(ME.lower).setMode(word)

      expect((await account()).mode).toEqual({ value, unified })
    }
  })

  test("a dex with an account value but no position or margin holds nothing in a unified account", async () => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower).setMode("unifiedAccount").setPerpState(null, { accountValue: "900.0" })
    const unified = await account()
    const other = accountRig()
    other.fake.mainnet.account(ME.lower).setPerpState(null, { accountValue: "900.0" })
    const standard = await other.account()

    expect(unified.perps).toEqual([])
    expect(unified.dexs_empty).toBe(1)
    expect(standard.perps).toHaveLength(1)
    expect(standard.perps[0]?.account_value).toBe("900.0")
  })
})

describe("account roles", () => {
  const cases = [
    ["user", undefined, { kind: "user", master: null, user: null }],
    ["vault", undefined, { kind: "vault", master: null, user: null }],
    ["subAccount", { master: OTHER.lower }, { kind: "sub_account", master: OTHER.shown, user: null }],
    ["agent", { user: OTHER.lower }, { kind: "agent", master: null, user: OTHER.shown }],
    ["somethingNew", undefined, { kind: "somethingNew", master: null, user: null }],
  ] as const

  test.each(cases)("%s", async (word, data, role) => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower).setRole(word, data)

    expect((await account()).role).toEqual(role)
  })

  test("an agent wallet's result says it holds nothing and names the account to read", async () => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower).setRole("agent", { user: OTHER.lower })
    const { notes } = await account()

    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain("agent wallet")
    expect(notes[0]).toContain("holds nothing")
    expect(notes[0]).toContain("`role.user`")
  })

  test("a role word of the venue's own is cut to the text cap", async () => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower).setRole("x".repeat(500))

    expect((await account()).role?.kind).toHaveLength(200)
  })
})

describe("account of an address the venue has never seen", () => {
  test("reads as missing, default, zeros, base fee rates and empty lists, not as an error, with a note", async () => {
    const { account } = accountRig()
    const result = await account({ address: OTHER.shown })

    expect(result).toMatchObject({
      address: OTHER.shown,
      role: { kind: "missing" },
      mode: { value: "default", unified: false },
      balances: [],
      balances_zero: 0,
      perps: [],
      dexs_read: 1,
      dexs_empty: 1,
      positions_omitted: 0,
      dexs_not_read: [],
    })
    expect(result.fees?.perp).toEqual({
      taker: { rate: "0.00045", bps: "4.5" },
      maker: { rate: "0.00015", bps: "1.5" },
    })
    expect(result.fees?.recent_volume).toMatchObject({ taker: "0", maker: "0", days: 15 })
    expect(result.notes).toHaveLength(1)
    expect(result.notes[0]).toContain("never seen this address")
    expect(result.notes[0]).toContain("zeros")
  })
})

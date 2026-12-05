import { describe, expect, test } from "bun:test"
import { ME, accountRig, populateDexs } from "./read.account.fixtures"
import { MAX_BALANCES, MAX_POSITIONS } from "./read.account.schema"
import { MAX_TEXT_CHARS } from "./text"

describe("account balances", () => {
  test("leaves out the balances whose total and hold are both 0, however written, and counts them", async () => {
    const { fake, account } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addBalance("USDC", { total: "5.0" })
      .addBalance("ZERO", { total: "0.0" })
      .addBalance("ZEROTOO", { total: "0", hold: "0.00" })
      .addBalance("LOCKED", { total: "0.0", hold: "3.0" })
    const result = await account()

    expect(result.balances.map((balance) => balance.coin)).toEqual(["USDC", "LOCKED"])
    expect(result.balances_zero).toBe(2)
    expect(result.balances_omitted).toBe(0)
  })

  test("gives available as the total less the hold, exact, and negative where the hold is more", async () => {
    const { fake, account } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addBalance("BIG", { total: "123456789012345678.123456789", hold: "0.000000001" })
      .addBalance("LOCKED", { total: "0.0", hold: "3.5" })
      .addBalance("FLOAT", { total: "0.3", hold: "0.1" })
    const { balances } = await account()

    expect(balances.map((balance) => balance.available)).toEqual(["123456789012345678.123456788", "-3.5", "0.2"])
  })

  test("a balance without a token index is kept with token null, and the others have theirs", async () => {
    const { fake, account } = accountRig()
    fake.mainnet
      .account(ME.lower)
      .addBalance("SPECIAL", { total: "1.0", token: null })
      .addBalance("USDC", { total: "2.0" })
    const { balances } = await account()

    expect(balances.map((balance) => [balance.coin, balance.token])).toEqual([
      ["SPECIAL", null],
      ["USDC", 0],
    ])
  })

  test("lists at most 50 in the venue's order, counts the rest and counts the zeros apart", async () => {
    const { fake, account } = accountRig()
    const held = fake.mainnet.account(ME.lower)
    for (let index = 0; index < MAX_BALANCES + 5; index++) {
      held.addBalance(`T${String(index).padStart(3, "0")}`, { total: `${index + 1}.0` })
    }
    held.addBalance("ZERO", { total: "0.0" })
    const result = await account()

    expect(result.balances).toHaveLength(MAX_BALANCES)
    expect(result.balances[0]?.coin).toBe("T000")
    expect(result.balances.at(-1)?.coin).toBe(`T${String(MAX_BALANCES - 1).padStart(3, "0")}`)
    expect(result.balances_omitted).toBe(5)
    expect(result.balances_zero).toBe(1)
  })

  test("exactly the cap leaves nothing out", async () => {
    const { fake, account } = accountRig()
    for (let index = 0; index < MAX_BALANCES; index++) {
      fake.mainnet.account(ME.lower).addBalance(`T${index}`, { total: "1.0" })
    }
    const result = await account()

    expect(result.balances).toHaveLength(MAX_BALANCES)
    expect(result.balances_omitted).toBe(0)
  })

  test("a token name longer than the text cap is cut", async () => {
    const { fake, account } = accountRig()
    fake.mainnet.account(ME.lower).addBalance("é".repeat(MAX_TEXT_CHARS + 20), { total: "1.0" })

    expect((await account()).balances[0]?.coin).toBe("é".repeat(MAX_TEXT_CHARS))
  })
})

describe("account positions", () => {
  function addPositions(own: number, xyz: number, fake: ReturnType<typeof accountRig>["fake"]): void {
    const held = fake.mainnet.account(ME.lower)
    for (let index = 0; index < own; index++) held.addPosition("BTC", { size: `${index + 1}.0` })
    for (let index = 0; index < xyz; index++) held.addPosition("xyz:GOLD", { size: `${index + 1}.0` })
  }

  test("lists at most 50 across the dexs in the venue's order, and counts the rest", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    addPositions(40, 20, fake)
    const result = await account()

    expect(result.perps.map((perp) => perp.positions.length)).toEqual([40, 10])
    expect(result.positions_omitted).toBe(10)
    expect(result.perps[1]?.positions[9]?.size).toBe("10.0")
  })

  test("a dex whose positions all fall past the cap keeps its entry and its figures", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    addPositions(MAX_POSITIONS, 3, fake)
    const result = await account()

    expect(result.perps).toHaveLength(2)
    expect(result.perps[1]?.positions).toEqual([])
    expect(result.perps[1]).toMatchObject({ dex: { name: "xyz" }, margin_used: "300.00" })
    expect(result.positions_omitted).toBe(3)
  })

  test("exactly the cap leaves nothing out", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    addPositions(30, 20, fake)
    const result = await account()

    expect(result.positions_omitted).toBe(0)
    expect(result.perps.flatMap((perp) => perp.positions)).toHaveLength(MAX_POSITIONS)
  })

  test("a position's coin and a dex's name longer than the text cap are cut", async () => {
    const { fake, account } = accountRig()
    const name = "d".repeat(MAX_TEXT_CHARS + 30)
    fake.mainnet.addDex({ name, markets: ["A"] })
    fake.mainnet.account(ME.lower).addPosition(`${name}:A`, { size: "1.0" })
    const [perp] = (await account()).perps

    expect(perp?.dex.name).toBe("d".repeat(MAX_TEXT_CHARS))
    expect(perp?.positions[0]?.coin).toBe("d".repeat(MAX_TEXT_CHARS))
  })

  test("a dex with margin used but no position, or with an account value, holds something and has an entry", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    fake.mainnet
      .account(ME.lower)
      .setPerpState(null, { accountValue: "12.0" })
      .setPerpState("xyz", { marginUsed: "4.0" })
    const result = await account()

    expect(result.perps.map((perp) => perp.dex.name)).toEqual([null, "xyz"])
    expect(result.perps[1]?.positions).toEqual([])
    expect(result.dexs_empty).toBe(2)
  })

  test("a dex with nothing, or with zeros written in any way, is counted empty and has no entry", async () => {
    const { fake, account } = accountRig()
    populateDexs(fake)
    fake.mainnet.account(ME.lower).setPerpState("xyz", { accountValue: "0.00", marginUsed: "-0.0" })
    const result = await account()

    expect(result.perps).toEqual([])
    expect(result.dexs_read).toBe(4)
    expect(result.dexs_empty).toBe(4)
  })
})

import { describe, expect, test } from "bun:test"
import { toolError } from "../rpc/client.fixtures"
import { ME, OTHER } from "./read.account.fixtures"
import { BASE, HOUR, SECOND, historyRig, isoMs } from "./read.history.fixtures"
import { fakeLedgerDelta } from "./testing"

const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }

/** The ledger of `ME` with one update of `type` and `fields` (and nothing of a sample) at `BASE`. */
async function entryOfPlain(type: string, fields: Record<string, unknown>) {
  const { fake, ledger } = historyRig()
  fake.mainnet.account(ME.lower).addLedgerUpdate({ time: BASE, delta: { type, ...fields } })
  return (await ledger(WINDOW)).entries[0]!
}

describe("ledger, a type this read does not know", () => {
  test("is returned with its type and every field in `more`, never dropped and never an error", async () => {
    const { fake, ledger } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .addLedgerUpdate({ time: BASE, delta: fakeLedgerDelta("futureUpdate") })
      .addLedgerUpdate({ time: BASE + SECOND, delta: fakeLedgerDelta("deposit") })
    const { entries, summary } = await ledger(WINDOW)

    expect(entries[0]).toMatchObject({ type: "futureUpdate", more: { widget: "gear", count: 3 }, more_omitted: 0 })
    expect(entries[0]).not.toHaveProperty("direction")
    expect(entries.map((entry) => entry.type)).toEqual(["futureUpdate", "deposit"])
    expect(summary?.by_type).toContainEqual({ type: "futureUpdate", entries: 1 })
  })

  test("takes no field of it for a named one, so a `usdc` it carries is in `more` and is not summed", async () => {
    const entry = await entryOfPlain("brandNew", { usdc: "5.0", user: ME.lower, destination: OTHER.lower })

    expect(entry).not.toHaveProperty("usdc")
    expect(entry).not.toHaveProperty("from")
    expect(entry).not.toHaveProperty("direction")
    expect(entry.more).toEqual({ usdc: "5.0", user: ME.lower, destination: OTHER.lower })
  })

  test("a type named like something on every object is no known type", async () => {
    const entry = await entryOfPlain("constructor", { usdc: "1.0" })

    expect(entry).toMatchObject({ type: "constructor", more: { usdc: "1.0" } })
  })
})

describe("ledger, `more` stays shallow", () => {
  test("keeps scalars, a list of objects and an object, and names what is deeper in `more_omitted`", async () => {
    const entry = await entryOfPlain("brandNew", {
      flat: { k: "v", n: 1, b: true, nothing: null },
      list: [1, 2, { x: 1, y: { z: 1 } }],
      deep: { a: { b: { c: 1 } } },
      flag: true,
      nothing: null,
      long: "x".repeat(300),
    })

    expect(entry.more).toEqual({
      flat: { k: "v", n: 1, b: true, nothing: null },
      list: [1, 2, { x: 1 }],
      deep: { a: {} },
      flag: true,
      nothing: null,
      long: "x".repeat(200),
    })
    expect(entry.more_omitted).toBe(2)
  })

  test("keeps at most 20 fields, and at most 20 items of a list or an object, and counts the rest", async () => {
    const fields = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`f${index}`, index]))
    const many = await entryOfPlain("brandNew", fields)
    const list = await entryOfPlain("brandNew", { items: Array.from({ length: 30 }, (_, index) => index) })

    expect(Object.keys(many.more)).toHaveLength(20)
    expect(many.more_omitted).toBe(5)
    expect((list.more.items as number[]).length).toBe(20)
    expect(list.more_omitted).toBe(10)
  })

  test("a known type's extra fields are bounded the same way, and a text of a field is cut", async () => {
    const entry = await entryOfPlain("liquidation", {
      liquidatedPositions: [{ coin: "x".repeat(300), szi: "1.0", extra: { deep: 1 } }],
      note: "y".repeat(300),
    })

    expect(entry.more.liquidatedPositions).toEqual([{ coin: "x".repeat(200), size: "1.0" }])
    expect(entry.more.note).toBe("y".repeat(200))
    expect(entry.more_omitted).toBe(1)
  })
})

describe("ledger, a named field that does not fit", () => {
  test("an address field that is no address goes to `more` and leaves the direction to the other party", async () => {
    const entry = await entryOfPlain("internalTransfer", { usdc: "1.0", user: "not an address", destination: ME.lower })

    expect(entry).toMatchObject({ to: ME.shown, direction: "in", more: { user: "not an address" } })
    expect(entry).not.toHaveProperty("from")
  })

  test.each([
    ["a number for an amount", { usdc: 5 }],
    ["an amount that is no decimal", { usdc: "abc" }],
    ["an amount in an exponent", { usdc: "1e3" }],
    ["a text for a flag", { usdc: "1.0", toPerp: "yes" }],
  ])("%s is an unexpected answer", async (_label, fields) => {
    const { fake, call } = historyRig()
    fake.mainnet.account(ME.lower).addLedgerUpdate({ time: BASE, delta: { type: "accountClassTransfer", ...fields } })
    const error = await toolError(call("ledger", { address: ME.shown, ...WINDOW }))

    expect(error.code).toBe("upstream_error")
    expect(error.message).toBe("Hyperliquid answered an unexpected list of ledger updates.")
  })
})

describe("ledger, the summary", () => {
  test("counts the types, the most first, and sums `usdc` in and out only where direction and `usdc` are known", async () => {
    const { fake, ledger } = historyRig()
    const account = fake.mainnet.account(ME.lower)
    const updates: [string, Record<string, unknown>][] = [
      ["deposit", { usdc: "100.0" }],
      ["deposit", { usdc: "50.5" }],
      ["withdraw", { usdc: "30.0" }],
      ["internalTransfer", { usdc: "7.25", user: ME.lower, destination: OTHER.lower }],
      ["accountClassTransfer", { usdc: "25.0" }],
      ["spotTransfer", { user: ME.lower, destination: OTHER.lower }],
      ["futureUpdate", { usdc: "9.0" }],
    ]
    updates.forEach(([type, fields], index) =>
      account.addLedgerUpdate({ time: BASE + index * SECOND, delta: fakeLedgerDelta(type, fields) }),
    )
    const { summary } = await ledger(WINDOW)

    expect(summary).toEqual({
      entries: 7,
      by_type: [
        { type: "deposit", entries: 2 },
        { type: "accountClassTransfer", entries: 1 },
        { type: "futureUpdate", entries: 1 },
        { type: "internalTransfer", entries: 1 },
        { type: "spotTransfer", entries: 1 },
        { type: "withdraw", entries: 1 },
      ],
      by_type_omitted: 0,
      usdc_in: "150.5",
      usdc_out: "37.25",
    })
  })

  test("lists at most 20 types and counts the rest", async () => {
    const { fake, ledger } = historyRig()
    const account = fake.mainnet.account(ME.lower)
    for (let index = 0; index < 25; index++) {
      account.addLedgerUpdate({ time: BASE + index, delta: { type: `type${String(index).padStart(2, "0")}` } })
    }
    const { summary } = await ledger(WINDOW)

    expect(summary?.entries).toBe(25)
    expect(summary?.by_type).toHaveLength(20)
    expect(summary?.by_type_omitted).toBe(5)
  })

  test("is over the page alone", async () => {
    const { fake, ledger } = historyRig()
    const account = fake.mainnet.account(ME.lower)
    for (let index = 0; index < 5; index++) {
      account.addLedgerUpdate({ time: BASE + index * SECOND, delta: fakeLedgerDelta("deposit", { usdc: "10.0" }) })
    }
    const page = await ledger({ ...WINDOW, limit: 2 })

    expect(page.summary).toMatchObject({ entries: 2, usdc_in: "20", usdc_out: "0" })
    expect(page.newer).toBe("more")
  })
})

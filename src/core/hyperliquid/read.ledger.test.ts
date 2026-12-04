import { describe, expect, test } from "bun:test"
import { parseEvmAddress } from "../evm/address"
import { ADDRESSES } from "./read.dexs.fixtures"
import { ME, OTHER } from "./read.account.fixtures"
import { BASE, DAY, HOUR, SECOND, historyRig, isoMs } from "./read.history.fixtures"
import { FAKE_LEDGER_TYPES, FAKE_NOW, fakeLedgerDelta } from "./testing"

const WINDOW = { start: isoMs(BASE), end: isoMs(BASE + HOUR) }
const THIRD = ADDRESSES.third
const VAULT = `0x${"cc".repeat(20)}`
const PARTY = `0x${"aa".repeat(20)}`

/** The ledger of `ME` with one update of `type` and `fields` at `BASE`, read as the tool gives it. */
async function entryOf(type: string, fields: Record<string, unknown> = {}) {
  const { fake, ledger } = historyRig()
  fake.mainnet.account(ME.lower).addLedgerUpdate({ time: BASE, delta: fakeLedgerDelta(type, fields) })
  return (await ledger(WINDOW)).entries[0]!
}

describe("ledger, each type mapped", () => {
  test("a deposit, a withdrawal and an account class transfer have their amounts and their direction", async () => {
    expect(await entryOf("deposit")).toEqual({
      time: "2026-06-10T00:00:00.000Z",
      hash: `0x${"1".padStart(64, "0")}`,
      type: "deposit",
      usdc: "100.0",
      direction: "in",
      more: {},
      more_omitted: 0,
    })
    expect(await entryOf("withdraw")).toMatchObject({
      usdc: "50.0",
      fee: "1.0",
      direction: "out",
      more: { nonce: 1_700_000_000_000 },
    })
    expect(await entryOf("accountClassTransfer")).toMatchObject({ usdc: "25.0", to_perp: true, direction: "internal" })
  })

  test("transfers name their parties in EIP-55 form and tell the direction from the address read", async () => {
    const parties = (from: string, to: string) => ({ user: from, destination: to })

    expect(await entryOf("internalTransfer", parties(ME.lower, OTHER.lower))).toMatchObject({
      usdc: "10.0",
      fee: "0.0",
      from: ME.shown,
      to: OTHER.shown,
      direction: "out",
    })
    expect(await entryOf("internalTransfer", parties(OTHER.lower, ME.lower))).toMatchObject({ direction: "in" })
    expect(await entryOf("subAccountTransfer", parties(ME.lower, ME.lower))).toMatchObject({ direction: "internal" })
    const between = await entryOf("subAccountTransfer", parties(OTHER.lower, THIRD.lower))
    expect(between).toMatchObject({ from: OTHER.shown, to: THIRD.shown })
    expect(between).not.toHaveProperty("direction")
  })

  test("a spot transfer and a send give the token, amount and value, and keep what has no place in `more`", async () => {
    const spot = await entryOf("spotTransfer", { user: ME.lower, destination: OTHER.lower })
    const send = await entryOf("send", { user: ME.lower, destination: ME.lower })

    expect(spot).toMatchObject({
      token: "HYPE",
      amount: "2.5",
      usdc_value: "75.0",
      fee: "0.0",
      fee_token: "HYPE",
      from: ME.shown,
      to: OTHER.shown,
      direction: "out",
      more: { nativeTokenFee: "0.0", nonce: 1_700_000_000_001 },
    })
    expect(spot).not.toHaveProperty("usdc")
    expect(send).toMatchObject({
      token: "USDC",
      direction: "internal",
      more: { sourceDex: "", destinationDex: "spot", nativeTokenFee: "0.0", nonce: 1_700_000_000_002 },
    })
  })

  test("a staking transfer, a genesis and a reward claim", async () => {
    const staking = await entryOf("cStakingTransfer")

    expect(staking).toMatchObject({ token: "HYPE", amount: "3.0", is_deposit: true, more: {} })
    expect(staking).not.toHaveProperty("direction")
    expect(await entryOf("spotGenesis")).toMatchObject({ token: "PURR", amount: "1000.0", direction: "in" })
    expect(await entryOf("rewardsClaim")).toMatchObject({ amount: "4.0", direction: "in", more: {} })
  })

  test("vault updates name the vault, and a withdrawal's net is its `usdc` with the rest in `more`", async () => {
    const vault = parseEvmAddress(VAULT)

    expect(await entryOf("vaultCreate")).toMatchObject({ vault, usdc: "100.0", direction: "out" })
    expect(await entryOf("vaultDeposit")).toMatchObject({ vault, usdc: "100.0", direction: "out" })
    expect(await entryOf("vaultDistribution")).toMatchObject({ vault, usdc: "100.0", direction: "in" })
    expect(await entryOf("vaultWithdraw")).toMatchObject({
      vault,
      usdc: "48.5",
      direction: "in",
      more: { user: PARTY, requestedUsd: "50.0", commission: "1.0", closingCost: "0.5", basis: "45.0" },
    })
    const commission = await entryOf("vaultLeaderCommission")
    expect(commission).toMatchObject({ usdc: "2.0", from: parseEvmAddress(PARTY), more: {} })
    expect(commission).not.toHaveProperty("direction")
  })

  test("a liquidation keeps its figures and its positions as `[{ coin, size }]` in `more`", async () => {
    const entry = await entryOf("liquidation")

    expect(entry).toMatchObject({ type: "liquidation", more_omitted: 0 })
    expect(entry.more).toEqual({
      liquidatedNtlPos: "1500.0",
      accountValue: "120.0",
      leverageType: "Cross",
      liquidatedPositions: [{ coin: "BTC", size: "0.02" }],
    })
    expect(entry).not.toHaveProperty("direction")
  })

  test("every type the fake has a sample of comes back with its type, none dropped", async () => {
    const { fake, ledger } = historyRig()
    const account = fake.mainnet.account(ME.lower)
    FAKE_LEDGER_TYPES.forEach((type, index) =>
      account.addLedgerUpdate({ time: BASE + index * SECOND, delta: fakeLedgerDelta(type) }),
    )
    const { entries } = await ledger(WINDOW)

    expect(entries.map((entry) => entry.type)).toEqual([...FAKE_LEDGER_TYPES])
  })
})

describe("ledger, the window", () => {
  test("reads the 30 days before now unless told, oldest first, with the milliseconds", async () => {
    const { fake, ledger } = historyRig()
    fake.mainnet
      .account(ME.lower)
      .addLedgerUpdate({ time: FAKE_NOW - 31 * DAY, delta: fakeLedgerDelta("deposit", { usdc: "1.0" }) })
      .addLedgerUpdate({ time: FAKE_NOW - 29 * DAY + 7, delta: fakeLedgerDelta("deposit", { usdc: "2.0" }) })
      .addLedgerUpdate({ time: FAKE_NOW - 10 * DAY, delta: fakeLedgerDelta("deposit", { usdc: "3.0" }) })
    const result = await ledger()

    expect(result.window).toEqual({ start: isoMs(FAKE_NOW - 30 * DAY), end: isoMs(FAKE_NOW) })
    expect(result.entries.map((entry) => entry.usdc)).toEqual(["2.0", "3.0"])
    expect(result.entries[0]?.time).toBe(isoMs(FAKE_NOW - 29 * DAY + 7))
    expect(fake.requests.map((request) => request.body)).toEqual([
      { type: "userNonFundingLedgerUpdates", user: ME.lower, startTime: FAKE_NOW - 30 * DAY, endTime: FAKE_NOW },
    ])
  })

  test("an address the venue has never seen reads as empty, and the note says what the ledger is not", async () => {
    const { ledger } = historyRig()
    const result = await ledger()

    expect(result).toMatchObject({ entries: [], summary: null, page: null, newer: "end" })
    expect(result.note).toContain("`fills` and `payments`")
    expect(result.note).toContain("staking rewards, vault equity and sub-accounts' own ledgers are not read")
    expect(result.note).toContain("not an account statement")
  })
})

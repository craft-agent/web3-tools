import { afterEach, describe, expect, test } from "bun:test"
import { CCTP_MESSENGER_V2 } from "../chains/cctp"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { readUsage } from "../grant/usage"
import { cleanGrantRigs, grantTo } from "./order.grants.testing"
import { allow, approveArgs, cleanRigs, depositArgs, makeDepositRig, type DepositRig } from "./deposit.testing"

afterEach(async () => {
  cleanRigs()
  await cleanGrantRigs()
})

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })

/** A rig that holds the allowance a deposit of up to 20 USDC needs, with a grant that covers any target and sets `bounds`. */
async function granted(bounds: Record<string, unknown> | null, overrides: Parameters<typeof grantTo>[2] = {}) {
  const rig = makeDepositRig()
  allow(rig, 20_000_000n)
  return grantTo(rig, bounds as never, overrides)
}

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing more is sent or recorded. */
async function expectRefused(rig: DepositRig, args: Record<string, unknown>, refusal: object): Promise<void> {
  const [sent, rows] = [rig.broadcasts().length, (await rig.rows()).length]
  for (const call of [() => rig.run(args), () => rig.invoke(args)]) await expect(call()).rejects.toMatchObject(refusal)
  expect(rig.broadcasts()).toHaveLength(sent)
  expect(await rig.rows()).toHaveLength(rows)
}

const measureOf = (rig: DepositRig, args: Record<string, unknown>) =>
  rig.tool.measure!(rig.tool.input.parse(args), rig.ctx) as Promise<Record<string, unknown>>

describe("what an approval and a deposit measure as", () => {
  test("an approval: its kind, the network and chain, the whole USDC, the call's max_fee and 0 of Circle's", async () => {
    expect(await measureOf(makeDepositRig(), approveArgs({ amount: "10.5" }))).toEqual({
      kind: "approve",
      chain: "testnet/base-sepolia",
      amount: 11,
      max_fee: 200000000000000,
      max_circle_fee: 0,
    })
  })

  test("a deposit: the same, and the call's max_circle_fee, in USDC's smallest unit", async () => {
    const rig = await granted(null)
    expect(await measureOf(rig, depositArgs({ amount: "10", max_circle_fee: "250000" }))).toEqual({
      kind: "deposit",
      chain: "testnet/base-sepolia",
      amount: 10,
      max_fee: 200000000000000,
      max_circle_fee: 250000,
    })
    expect((await measureOf(rig, depositArgs({ amount: "10.000001" }))).amount).toBe(11)
    expect((await measureOf(rig, depositArgs({ amount: "0.5" }))).amount).toBe(1)
  })

  test("the network is part of the path: a mainnet chain is a different one", async () => {
    const rig = makeDepositRig({ network: "mainnet" })
    expect((await measureOf(rig, approveArgs({ network: "mainnet", chain: "base" }))).chain).toBe("mainnet/base")
  })

  test("nothing is read beyond the build's: no write, one Circle quote, mainnet's venue asked userRole alone", async () => {
    const rig = await granted(null)
    await measureOf(rig, depositArgs())
    expect(rig.broadcasts()).toHaveLength(0)
    expect(rig.fake.circle.requests).toHaveLength(1)
    expect(new Set(rig.fake.venue.requests.map((request) => request.type))).toEqual(new Set(["userRole"]))
    expect(rig.fake.chain.requestsOf("eth_sendRawTransaction")).toEqual([])
  })

  test("a call the gate refuses has no measure", async () => {
    const rig = await granted(null)
    await expect(measureOf(rig, depositArgs({ chain: "base" }))).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(measureOf(rig, depositArgs({ amount: "30" }))).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(measureOf(rig, approveArgs({ amount: "5" }))).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("web3_hyperliquid_deposit under a grant that sets every bound", () => {
  const all = {
    kind: ["approve", "deposit"],
    chain: ["testnet"],
    amount: 10,
    max_fee: 200000000000000,
    max_circle_fee: 300000,
  }

  test("an approval and a deposit inside them run, and the ledger and the grant's usage record both", async () => {
    const rig = makeDepositRig()
    await grantTo(rig, all)
    const approved = await rig.run(approveArgs())
    const deposited = await rig.run(depositArgs())

    expect([approved.outcome, deposited.outcome]).toEqual(["confirmed", "confirmed"])
    expect((await rig.rows()).map((row) => [row.kind, row.id])).toEqual([
      ["approve", approved.ledger_row],
      ["deposit", deposited.ledger_row],
    ])
    const { grants } = rig.ctx
    expect(await readUsage({ dir: grants!.dir, key: grants!.key })).toMatchObject([
      {
        kind: "start",
        grant: "g1",
        tool: "web3_hyperliquid_deposit",
        measure: { kind: "approve", chain: "testnet/base-sepolia", amount: 10, max_circle_fee: 0 },
      },
      { kind: "end", outcome: "ok" },
      { kind: "start", measure: { kind: "deposit", amount: 10, max_circle_fee: 300000 } },
      { kind: "end", outcome: "ok" },
    ])
  })

  test("an amount at the bound runs, and one above it, rounded up, is forbidden", async () => {
    expect((await (await granted(all)).run(depositArgs({ amount: "10" }))).outcome).toBe("confirmed")
    await expectRefused(await granted(all), depositArgs({ amount: "10.000001" }), forbiddenBy("amount"))
  })

  test("a max_fee at the bound runs, and one above it is forbidden", async () => {
    await expectRefused(await granted({ ...all, max_fee: 199999999999999 }), depositArgs(), forbiddenBy("max_fee"))
    expect((await (await granted(all)).run(depositArgs())).outcome).toBe("confirmed")
  })

  test("a max_circle_fee at the bound runs, and one above it is forbidden", async () => {
    await expectRefused(
      await granted({ ...all, max_circle_fee: 299999 }),
      depositArgs({ max_circle_fee: "300000" }),
      forbiddenBy("max_circle_fee"),
    )
    expect(
      (await (await granted({ ...all, max_circle_fee: 250000 })).run(depositArgs({ max_circle_fee: "250000" })))
        .outcome,
    ).toBe("confirmed")
  })

  test("a bound of 0 for Circle's fee covers an approval, which takes none, and forbids a deposit", async () => {
    const rig = makeDepositRig()
    await grantTo(rig, { max_circle_fee: 0 })
    expect((await rig.run(approveArgs())).outcome).toBe("confirmed")
    await expectRefused(rig, depositArgs(), forbiddenBy("max_circle_fee"))
  })
})

describe("what each bound of a grant covers and refuses", () => {
  test("kind: the kinds listed, and no other", async () => {
    const rig = await granted({ kind: ["deposit"] })
    expect((await rig.run(depositArgs())).outcome).toBe("confirmed")
    await expectRefused(rig, approveArgs({ amount: "30" }), forbiddenBy("kind"))
  })

  test("chain: a network covers every chain that pairs with it, a chain only that one", async () => {
    const network = await granted({ chain: ["testnet"] })
    expect((await network.run(depositArgs())).outcome).toBe("confirmed")
    const exact = await granted({ chain: ["testnet/base-sepolia"] })
    expect((await exact.run(depositArgs())).outcome).toBe("confirmed")
    await expectRefused(await granted({ chain: ["testnet/sepolia"] }), depositArgs(), forbiddenBy("chain"))
    await expectRefused(await granted({ chain: ["mainnet"] }), depositArgs(), forbiddenBy("chain"))
    await expectRefused(await granted({ chain: ["testnet/base"] }), depositArgs(), forbiddenBy("chain"))
  })
})

describe("what a grant over the deposit tool is", () => {
  test("with no grant at all it is forbidden, and nothing is sent", async () => {
    await expectRefused(await granted(null), depositArgs(), { code: "forbidden", details: { reason: "no_grant" } })
  })

  test("a grant that names the wallet and its account covers a deposit, and not an approval, whose spender is another target", async () => {
    const rig = await granted(
      {},
      { targets: [`from:${HARDHAT_ADDRESS_0}`, `to:hyperliquid/testnet/${HARDHAT_ADDRESS_0}`] },
    )
    expect((await rig.run(depositArgs())).outcome).toBe("confirmed")
    await expectRefused(rig, approveArgs({ amount: "30" }), { code: "forbidden", details: { reason: "target" } })
    const approving = await grantTo(
      makeDepositRig(),
      {},
      { targets: [`from:${HARDHAT_ADDRESS_0}`, `spender:${CCTP_MESSENGER_V2.testnet}`] },
    )
    expect((await approving.run(approveArgs({ amount: "5" }))).outcome).toBe("confirmed")
  })

  test("a quote that cannot be read fails the call before the grant is asked, and nothing is sent", async () => {
    const rig = await granted({ max_circle_fee: 300000 })
    rig.fake.circle.failure = { status: 500 }
    await expect(rig.invoke(depositArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.broadcasts()).toEqual([])
  })
})

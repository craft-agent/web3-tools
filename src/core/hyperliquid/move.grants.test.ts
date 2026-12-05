import { afterEach, describe, expect, test } from "bun:test"
import { readUsage } from "../grant/usage"
import { cleanGrantRigs, grantTo } from "./order.grants.testing"
import {
  DEST,
  EVM_RECIPIENT,
  PURR_ID,
  makeMoveRig,
  sendArgs,
  transferArgs,
  withdrawArgs,
  type MoveRig,
} from "./move.testing"
import { OWNER } from "./write.fixtures"

afterEach(cleanGrantRigs)

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing more is posted or recorded. */
async function expectRefused(rig: MoveRig, args: Record<string, unknown>, refusal: object): Promise<void> {
  const [posts, rows] = [rig.posts().length, (await rig.rows()).length]
  for (const call of [() => rig.run(args), () => rig.invoke(args)]) {
    await expect(call()).rejects.toMatchObject(refusal)
  }
  expect(rig.posts()).toHaveLength(posts)
  expect(await rig.rows()).toHaveLength(rows)
}

const granted = (bounds: Record<string, unknown> | null) => grantTo(makeMoveRig(), bounds as never)

const measureOf = (rig: MoveRig, args: Record<string, unknown>) =>
  rig.tool.measure!(rig.tool.input.parse(args), rig.ctx) as Promise<Record<string, unknown>>

describe("what a move measures as", () => {
  test("a withdrawal: its kind, the chain and the recipient in lower case, USDC, the whole units and the call's max_fee", async () => {
    expect(await measureOf(makeMoveRig(), withdrawArgs({ amount: "10.5" }))).toEqual({
      kind: "withdraw",
      recipient: `base-sepolia/${EVM_RECIPIENT.toLowerCase()}`,
      token: "USDC",
      amount: 11,
      max_fee: 200000,
    })
  })

  test("a send of USDC and of a token: the network and the destination, USDC or the token's id, and no max_fee", async () => {
    const rig = makeMoveRig()
    expect(await measureOf(rig, sendArgs({ amount: "4" }))).toEqual({
      kind: "send",
      recipient: `testnet/${DEST.toLowerCase()}`,
      token: "USDC",
      amount: 4,
      max_fee: 0,
    })
    expect(await measureOf(rig, sendArgs({ token: PURR_ID, amount: "2.000001" }))).toMatchObject({
      token: PURR_ID,
      amount: 3,
      max_fee: 0,
    })
  })

  test("a transfer stays in the account: the network and self, USDC, and no max_fee", async () => {
    expect(await measureOf(makeMoveRig(), transferArgs({ to: "perp", amount: "7" }))).toEqual({
      kind: "transfer",
      recipient: "testnet/self",
      token: "USDC",
      amount: 7,
      max_fee: 0,
    })
  })

  test("the network is part of the path, a mainnet chain is a different one, and nothing is read beyond the build's", async () => {
    const rig = makeMoveRig()
    expect((await measureOf(rig, withdrawArgs({ network: "mainnet", chain: "base" }))).recipient).toBe(
      `base/${EVM_RECIPIENT.toLowerCase()}`,
    )
    const reads = rig.fake.requests.map((request) => request.type)
    expect(new Set(reads)).toEqual(new Set(["userAbstraction", "clearinghouseState", "spotMetaAndAssetCtxs"]))
    expect(rig.evm.requests).toHaveLength(1)
  })

  test("a move the gate refuses has no measure", async () => {
    const rig = makeMoveRig()
    await expect(measureOf(rig, withdrawArgs({ chain: "base" }))).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(measureOf(rig, sendArgs({ amount: "1000" }))).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("web3_hyperliquid_move under a grant that sets every bound", () => {
  const all = {
    kind: ["withdraw", "send", "transfer"],
    recipient: ["base-sepolia", "testnet"],
    token: ["USDC", PURR_ID],
    amount: 10,
    max_fee: 200000,
  }

  test("a withdrawal and a send inside them run and post once each; the ledger and the grant's usage record them", async () => {
    const rig = await granted(all)
    const withdrawn = await rig.run(withdrawArgs())
    const sent = await rig.run(sendArgs({ token: PURR_ID, amount: "2" }))

    expect([withdrawn.outcome, sent.outcome]).toEqual(["confirmed", "confirmed"])
    expect(rig.posts()).toHaveLength(2)
    expect((await rig.rows()).map((row) => [row.kind, row.id])).toEqual([
      ["withdraw", withdrawn.ledger_row],
      ["send", sent.ledger_row],
    ])
    const { grants } = rig.ctx
    expect(await readUsage({ dir: grants!.dir, key: grants!.key })).toMatchObject([
      {
        kind: "start",
        grant: "g1",
        tool: "web3_hyperliquid_move",
        measure: {
          kind: "withdraw",
          recipient: `base-sepolia/${EVM_RECIPIENT.toLowerCase()}`,
          token: "USDC",
          amount: 10,
          max_fee: 200000,
        },
      },
      { kind: "end", outcome: "ok" },
      { kind: "start", measure: { kind: "send", token: PURR_ID, amount: 2, max_fee: 0 } },
      { kind: "end", outcome: "ok" },
    ])
  })

  test("an amount at the bound runs, and one above it, rounded up, is forbidden", async () => {
    expect((await (await granted(all)).run(sendArgs({ amount: "10" }))).outcome).toBe("confirmed")
    await expectRefused(await granted(all), sendArgs({ amount: "10.000001" }), forbiddenBy("amount"))
  })

  test("a max_fee at the bound runs, and one above it is forbidden", async () => {
    expect((await (await granted(all)).run(withdrawArgs({ max_fee: "200000" }))).outcome).toBe("confirmed")
    await expectRefused(
      await granted({ ...all, max_fee: 199999 }),
      withdrawArgs({ max_fee: "200000" }),
      forbiddenBy("max_fee"),
    )
  })

  test("a send and a transfer take no max_fee, so a bound of 0 covers them and forbids a withdrawal", async () => {
    const rig = await granted({ max_fee: 0 })
    expect((await rig.run(sendArgs())).outcome).toBe("confirmed")
    expect((await rig.run(transferArgs())).outcome).toBe("confirmed")
    await expectRefused(rig, withdrawArgs({ max_fee: "200000" }), forbiddenBy("max_fee"))
  })
})

describe("what each bound of a grant covers and refuses", () => {
  test("kind: the kinds listed, and no other", async () => {
    const rig = await granted({ kind: ["send"] })
    expect((await rig.run(sendArgs())).outcome).toBe("confirmed")
    await expectRefused(rig, withdrawArgs(), forbiddenBy("kind"))
    await expectRefused(rig, transferArgs(), forbiddenBy("kind"))
  })

  test("recipient: a chain covers every address on it, an address only that address, and self a transfer", async () => {
    const chain = await granted({ recipient: ["base-sepolia"] })
    expect((await chain.run(withdrawArgs())).outcome).toBe("confirmed")
    await expectRefused(chain, withdrawArgs({ chain: "sepolia" }), forbiddenBy("recipient"))
    await expectRefused(chain, sendArgs(), forbiddenBy("recipient"))
    const exact = await granted({ recipient: [`testnet/${DEST.toLowerCase()}`] })
    expect((await exact.run(sendArgs())).outcome).toBe("confirmed")
    await expectRefused(exact, sendArgs({ to: "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65" }), forbiddenBy("recipient"))
    await expectRefused(exact, transferArgs(), forbiddenBy("recipient"))
    const self = await granted({ recipient: ["testnet/self"] })
    expect((await self.run(transferArgs())).outcome).toBe("confirmed")
    await expectRefused(self, sendArgs(), forbiddenBy("recipient"))
  })

  test("recipient: an address on the wrong network or under the wrong chain is not covered", async () => {
    const rig = await granted({ recipient: [`mainnet/${DEST.toLowerCase()}`, `base/${EVM_RECIPIENT.toLowerCase()}`] })
    await expectRefused(rig, sendArgs(), forbiddenBy("recipient"))
    await expectRefused(rig, withdrawArgs(), forbiddenBy("recipient"))
  })

  test("token: USDC covers every move of USDC and no token, and a token's id covers that token alone", async () => {
    const usdc = await granted({ token: ["USDC"] })
    for (const args of [withdrawArgs(), sendArgs(), transferArgs()])
      expect((await usdc.run(args)).outcome).toBe("confirmed")
    await expectRefused(usdc, sendArgs({ token: PURR_ID }), forbiddenBy("token"))
    const purr = await granted({ token: [PURR_ID] })
    expect((await purr.run(sendArgs({ token: PURR_ID }))).outcome).toBe("confirmed")
    await expectRefused(purr, sendArgs(), forbiddenBy("token"))
    await expectRefused(purr, withdrawArgs(), forbiddenBy("token"))
  })
})

describe("what a grant over the move tool is", () => {
  test("with no grant at all it is forbidden, and nothing is posted", async () => {
    await expectRefused(await granted(null), sendArgs(), { code: "forbidden", details: { reason: "no_grant" } })
  })

  test("a grant that names only the wallet and a recipient covers only them", async () => {
    const narrow = await grantTo(makeMoveRig(), {}, { targets: [`account:testnet/${OWNER}`, `to:testnet/${DEST}`] })
    expect((await narrow.run(sendArgs())).outcome).toBe("confirmed")
    await expect(narrow.run(sendArgs({ to: "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65" }))).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "target" },
    })
    await expect(narrow.run(withdrawArgs())).rejects.toMatchObject({ code: "forbidden", details: { reason: "target" } })
  })

  test("a fee that cannot be read fails the call before the grant is asked, and nothing is posted", async () => {
    const rig = await granted({ max_fee: 200000 })
    rig.evm.failure = { error: { code: -32000, message: "down" } }
    await expect(rig.invoke(withdrawArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toEqual([])
  })
})

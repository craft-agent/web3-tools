import { afterEach, describe, expect, test } from "bun:test"
import { readUsage } from "../grant/usage"
import {
  cleanLeverageRigs,
  leverageArgs,
  makeLeverageRig,
  marginArgs,
  marginOf,
  type LeverageRig,
} from "./leverage.testing"
import { cleanGrantRigs, grantTo } from "./order.grants.testing"
import { OWNER } from "./write.fixtures"

afterEach(() => {
  cleanGrantRigs()
  cleanLeverageRigs()
})

const forbiddenBy = (bound: string) => ({ code: "forbidden", details: { reason: "bound", bound } })

/** The call is refused whichever way it comes (the approval flow, or a bare call), and nothing more is posted or recorded. */
async function expectRefused(rig: LeverageRig, args: Record<string, unknown>, refusal: object): Promise<void> {
  const [posts, rows] = [rig.posts().length, (await rig.rows()).length]
  for (const call of [() => rig.run(args), () => rig.invoke(args)]) {
    await expect(call()).rejects.toMatchObject(refusal)
  }
  expect(rig.posts()).toHaveLength(posts)
  expect(await rig.rows()).toHaveLength(rows)
}

const granted = (bounds: Record<string, unknown> | null) => grantTo(makeLeverageRig(), bounds as never)

describe("web3_hyperliquid_leverage under a grant that sets every bound", () => {
  const all = { market: ["testnet/perp"], leverage: 5, margin: 10, increase: true }

  test("a leverage change inside them runs and posts once; the ledger and the grant's usage record it", async () => {
    const rig = await granted(all)
    const result = await rig.run(leverageArgs({ leverage: 5 }))

    expect(result.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(1)
    expect(await rig.rows()).toMatchObject([{ kind: "leverage", outcome: "confirmed", id: result.ledger_row }])
    const { grants } = rig.ctx
    expect(await readUsage({ dir: grants!.dir, key: grants!.key })).toMatchObject([
      {
        kind: "start",
        grant: "g1",
        tool: "web3_hyperliquid_leverage",
        measure: { market: "testnet/perp/BTC", leverage: 5, margin: 0, increase: true },
      },
      { kind: "end", outcome: "ok" },
    ])
  })

  test("a leverage of 5 under a bound of 5 runs and 6 is forbidden", async () => {
    const rig = await granted(all)
    expect((await rig.run(leverageArgs({ leverage: 5, mode: "isolated" }))).outcome).toBe("confirmed")
    await expectRefused(await granted(all), leverageArgs({ leverage: 6 }), forbiddenBy("leverage"))
  })

  test("margin removed is covered up to the bound rounded up, and a unit over it is forbidden", async () => {
    const rig = await granted(all)
    expect((await rig.run(marginArgs({ direction: "remove", amount: "10" }))).outcome).toBe("confirmed")
    expect(marginOf(rig, "ETH")).toBe("40")
    await expectRefused(
      await granted(all),
      marginArgs({ direction: "remove", amount: "10.000001" }),
      forbiddenBy("margin"),
    )
  })

  test.each([
    ["a market the path does not cover", "market", { market: ["testnet/dex"] }, marginArgs()],
    ["a market of another network", "market", { market: ["mainnet"] }, leverageArgs()],
  ])("%s is forbidden, and nothing is posted", async (_what, bound, limits, args) => {
    await expectRefused(await granted({ ...all, ...limits }), args, forbiddenBy(bound))
  })

  test("margin added is measured as 0 and covered whatever its size, and so is a leverage change by the margin bound", async () => {
    const rig = await granted({ margin: 0 })
    expect((await rig.run(marginArgs({ amount: "400" }))).outcome).toBe("confirmed")
    expect((await rig.run(leverageArgs({ leverage: 20 }))).outcome).toBe("confirmed")
    await expectRefused(
      await granted({ margin: 0 }),
      marginArgs({ direction: "remove", amount: "0.5" }),
      forbiddenBy("margin"),
    )
  })
})

describe("what a grant with increase set to false delegates", () => {
  test("it covers adding margin, and forbids removing it and every leverage change", async () => {
    const rig = await granted({ increase: false })
    expect((await rig.run(marginArgs({ amount: "5" }))).outcome).toBe("confirmed")
    expect(marginOf(rig, "ETH")).toBe("55")
    await expectRefused(rig, marginArgs({ direction: "remove" }), forbiddenBy("increase"))
    await expectRefused(rig, leverageArgs({ leverage: 1, mode: "isolated" }), forbiddenBy("increase"))
    expect(await rig.rows()).toHaveLength(1)
    expect(marginOf(rig, "ETH")).toBe("55")
  })

  test("with increase set to true, or left out, a leverage change is covered", async () => {
    expect((await (await granted({ increase: true })).run(leverageArgs())).outcome).toBe("confirmed")
    expect((await (await granted({})).run(leverageArgs())).outcome).toBe("confirmed")
  })
})

describe("what a grant over the leverage tool is", () => {
  test("with no grant at all it is forbidden, and nothing is posted", async () => {
    await expectRefused(await granted(null), leverageArgs(), { code: "forbidden", details: { reason: "no_grant" } })
  })

  test("a grant that names only the wallet and the market covers only them", async () => {
    const narrow = await grantTo(
      makeLeverageRig(),
      {},
      { targets: [`account:testnet/${OWNER}`, "market:testnet/perp/BTC"] },
    )
    expect((await narrow.run(leverageArgs())).outcome).toBe("confirmed")
    await expect(narrow.run(leverageArgs({ coin: "ETH" }))).rejects.toMatchObject({
      code: "forbidden",
      details: { reason: "target" },
    })
  })

  test("a position that cannot be read fails the call before the grant is asked, and nothing is posted", async () => {
    const rig = await granted({ margin: 100 })
    rig.fake.inject("testnet", "clearinghouseState", { status: 500, body: null })
    await expect(rig.invoke(marginArgs())).rejects.toMatchObject({ code: "upstream_error" })
    expect(rig.posts()).toEqual([])
  })
})

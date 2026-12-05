import { afterEach, describe, expect, test } from "bun:test"
import { cleanLeverageRigs, leverageArgs, makeLeverageRig, marginArgs } from "./leverage.testing"

afterEach(cleanLeverageRigs)

describe("the arguments of web3_hyperliquid_leverage", () => {
  test.each([
    ["no network", leverageArgs({ network: undefined })],
    ["a network that is not in the table", leverageArgs({ network: "devnet" })],
    ["no coin", leverageArgs({ coin: undefined })],
    ["no kind", leverageArgs({ kind: undefined })],
    ["a kind that is neither", leverageArgs({ kind: "cross" })],
    ["a leverage of 0", leverageArgs({ leverage: 0 })],
    ["a leverage of 1.5", leverageArgs({ leverage: 1.5 })],
    ["a negative leverage", leverageArgs({ leverage: -2 })],
    ["a leverage written as text", leverageArgs({ leverage: "5" })],
    ["a mode that is neither", leverageArgs({ mode: "portfolio" })],
    ["an amount that is no plain decimal", marginArgs({ amount: "1e3" })],
    ["a negative amount", marginArgs({ amount: "-1" })],
    ["an amount as a number", marginArgs({ amount: 10 })],
    ["a direction that is neither", marginArgs({ direction: "move" })],
    ["a max_fee, which this tool does not take", leverageArgs({ max_fee: "1" })],
    ["a reduce_only, which this tool does not take", marginArgs({ reduce_only: true })],
  ])("%s is invalid_argument, and nothing is asked of the venue", async (_what, args) => {
    const rig = makeLeverageRig()
    await expect(rig.invoke(args)).rejects.toMatchObject({ code: "invalid_argument" })
    expect(rig.fake.requests).toEqual([])
  })

  test.each([
    [
      "a leverage change with no leverage",
      leverageArgs({ leverage: undefined }),
      "A `leverage` change needs a `leverage` and a `mode`.",
    ],
    [
      "a leverage change with no mode",
      leverageArgs({ mode: undefined }),
      "A `leverage` change needs a `leverage` and a `mode`.",
    ],
    [
      "an amount with a leverage change",
      leverageArgs({ amount: "1" }),
      "`amount` and `direction` are for a `margin` change; a `leverage` change takes a `leverage` and a `mode`, so leave them out.",
    ],
    [
      "a direction with a leverage change",
      leverageArgs({ direction: "add" }),
      "`amount` and `direction` are for a `margin` change; a `leverage` change takes a `leverage` and a `mode`, so leave them out.",
    ],
    [
      "a margin change with no amount",
      marginArgs({ amount: undefined }),
      "A `margin` change needs an `amount` and a `direction`.",
    ],
    [
      "a margin change with no direction",
      marginArgs({ direction: undefined }),
      "A `margin` change needs an `amount` and a `direction`.",
    ],
    [
      "a leverage with a margin change",
      marginArgs({ leverage: 5 }),
      "`leverage` and `mode` are for a `leverage` change; a `margin` change takes an `amount` and a `direction`, so leave them out.",
    ],
    [
      "a mode with a margin change",
      marginArgs({ mode: "cross" }),
      "`leverage` and `mode` are for a `leverage` change; a `margin` change takes an `amount` and a `direction`, so leave them out.",
    ],
  ])("%s is refused before anyone is asked and before the venue is", async (_what, args, message) => {
    const rig = makeLeverageRig()
    const approval = await rig.approve(args)
    expect(approval.refused).toMatchObject({ code: "invalid_argument", message })
    await expect(rig.invoke(args)).rejects.toMatchObject({ code: "invalid_argument", message })
    expect(rig.fake.requests).toEqual([])
  })

  test.each([
    ["zero", "0", "`amount` must be more than 0."],
    ["zero written with decimals", "0.000000", "`amount` must be more than 0."],
    [
      "7 decimals",
      "0.0000001",
      "The `amount` 0.0000001 has more than the 6 decimals margin takes, and it is never rounded.",
    ],
    [
      "7 decimals with the last one kept",
      "1.1234565",
      "The `amount` 1.1234565 has more than the 6 decimals margin takes, and it is never rounded.",
    ],
    [
      "more than the action carries exactly",
      "9007199254.740992",
      "The `amount` 9007199254.740992 is more than a margin change carries, which is at most 9007199254.740991.",
    ],
  ])("an amount of %s is refused with the venue asked for nothing", async (_what, amount, message) => {
    const rig = makeLeverageRig()
    await expect(rig.invoke(marginArgs({ amount }))).rejects.toMatchObject({ code: "invalid_argument", message })
    expect(rig.posts()).toEqual([])
    expect(await rig.rows()).toEqual([])
  })

  test("an amount with trailing zeros is taken, and 6 decimals are exact", async () => {
    const rig = makeLeverageRig()
    await rig.invoke(marginArgs({ amount: "1.500000" }))
    await rig.invoke(marginArgs({ amount: "0.000001" }))
    expect(rig.posts().map(({ body }) => (body as { action: { ntli: number } }).action.ntli)).toEqual([1_500_000, 1])
  })
})

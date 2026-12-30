import { afterEach, describe, expect, test } from "bun:test"
import type { ToolContext, ToolSpec } from "../core"
import { cleanRigs, makeRig as makeEvmRig, tokenArgs } from "../core/evm/send.testing"
import { leverageArgs, makeLeverageRig } from "../core/hyperliquid/leverage.testing"
import { makeModifyRig, modifyArgs } from "../core/hyperliquid/modify.testing"
import { makeMoveRig, sendArgs } from "../core/hyperliquid/move.testing"
import { makeOrderRig, orderArgs } from "../core/hyperliquid/order.testing"
import { cleanVenueToolRigs, type VenueToolRig } from "../core/hyperliquid/venue.rig"
import { makeRig as makeSolanaRig, solArgs } from "../core/solana/send.testing"
import type { ToolRig } from "../core/write/testing"
import { ALL_TOOLS } from "../tools"
import { approvalOf } from "./pin"

/** A call over a rig's fake chain or venue. */
type Call = {
  spec: ToolSpec
  args: Record<string, unknown>
  ctx: ToolContext
  /** Runs `hook` before every read that reaches the fake from now on. */
  beforeRead(hook: () => void): void
  /** What the rig shows as signed, sent or recorded. */
  traces(): Promise<unknown[]>
}

function onChain(rig: ToolRig<any, any>, args: Record<string, unknown>): Call {
  return {
    spec: rig.tool,
    args,
    ctx: rig.ctx,
    beforeRead: (hook) => (rig.beforeRequest = hook),
    traces: async () => [...rig.broadcasts(), ...(await rig.rows())],
  }
}

function onVenue(rig: VenueToolRig<any, any>, args: Record<string, unknown>): Call {
  return {
    spec: rig.tool,
    args,
    ctx: rig.ctx,
    beforeRead: (hook) => (rig.beforeInfo = hook),
    traces: async () => [...rig.posts(), ...(await rig.rows())],
  }
}

describe("a tool whose arguments do not say what the call will do", () => {
  afterEach(() => {
    cleanRigs()
    cleanVenueToolRigs()
  })

  /** One call of each tool that needs its description, each of which reads its chain or venue to be described. */
  const CALLS: [string, () => Call][] = [
    // A token, since describing a send of the native coin to an address reads nothing from the node.
    ["an EVM send", () => onChain(makeEvmRig(), tokenArgs())],
    ["a Solana send", () => onChain(makeSolanaRig(), solArgs())],
    ["a Hyperliquid move", () => onVenue(makeMoveRig(), sendArgs())],
    ["a modify", () => onVenue(makeModifyRig(), modifyArgs())],
    ["an order", () => onVenue(makeOrderRig(), orderArgs())],
    ["a leverage change", () => onVenue(makeLeverageRig(), leverageArgs())],
  ]

  test("is one of these", () => {
    const needing = ALL_TOOLS.filter((spec) => spec.needsDescription).map(({ id }) => id)
    expect(CALLS.map(([, setUp]) => setUp().spec.id).sort()).toEqual(needing.sort())
  })

  test.each(CALLS)("is refused when its description cannot be read, and no one is asked: %s", async (_what, setUp) => {
    const { spec, args, ctx, beforeRead, traces } = setUp()
    // The gate makes the same reads and runs first, so the reads fail only once describing has begun.
    let describing = false
    const watched: ToolSpec = {
      ...spec,
      describe(input, context) {
        describing = true
        return spec.describe!(input, context)
      },
    }
    const working = await approvalOf(watched, args, ctx)
    expect(working.refused).toBeUndefined()
    expect(working.description).toBeDefined()
    expect(working.pin).toBeString()

    describing = false
    beforeRead(() => {
      if (describing) throw Object.assign(new Error(), { name: "DownWhileDescribing" })
    })
    const approval = await approvalOf(watched, args, ctx)
    expect(approval.refused?.code).toBe("upstream_error")
    expect(approval.refused?.message).toContain("could not be reached (DownWhileDescribing)")
    expect(approval.resources).toBeUndefined()
    expect(await traces()).toEqual([])
  })
})

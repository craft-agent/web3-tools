import { rmSync } from "node:fs"
import type { z } from "zod"
import { approvalOf, checkPin, type Approval } from "../../entry/pin"
import { readLedger } from "../ledger/store"
import type { ToolRuntime } from "../runtime"
import { ABANDON_PHRASE, fakeRuntime, HARDHAT_KEY_0, makeStateDir } from "../signer/testing"
import { invoke, type ToolContext } from "../tool"
import { defineHyperliquidCancel } from "./cancel"
import type { cancelOutput } from "./cancel.schema"
import { FakeVenue } from "./testing"
import { EXCHANGE_PATH } from "./testing.exchange"
import { OWNER } from "./write.fixtures"

/** The client order ids of the two open orders a rig starts with, and the ids of the orders. */
export const CLOID_1 = "0x0123456789abcdef0123456789abcdef"
export const CLOID_2 = "0xfedcba9876543210fedcba9876543210"
export const OID_1 = 1001
export const OID_2 = 1002

/** The result of the tool. */
export type CancelResult = z.output<typeof cancelOutput>

/** `web3_hyperliquid_cancel` wired to a fake venue, a fresh state directory and a clock a test moves. */
export type CancelRig = {
  fake: FakeVenue
  stateDir: string
  runtime: ToolRuntime
  /** The clock of the venue and the runtime, in milliseconds. */
  clock: { now: number }
  /** The call's context; a test may replace it between calls. */
  ctx: ToolContext
  tool: ReturnType<typeof defineHyperliquidCancel>
  /** Runs before every info request reaches the fake, with its `type` and how many of that type there have been, so a test can change the venue at an exact step of a call. */
  beforeInfo: ((type: string, count: number) => void) | undefined
  approve(args: unknown): Promise<Approval>
  /** The whole approval flow of a native entry point: gate and approval, the pin check, then the run. */
  run(args: unknown): Promise<CancelResult>
  /** Runs the call without the approval flow, as an MCP client's call is. */
  invoke(args: unknown): Promise<CancelResult>
  rows(): ReturnType<typeof readLedger>
  /** The posts the fake's exchange received, in order. */
  posts(): FakeVenue["requests"]
}

const stateDirs: string[] = []

/** Removes the state directories the rigs made. */
export function cleanCancelRigs(): void {
  for (const dir of stateDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

/**
 * A rig whose two networks know `main` (Hardhat's first key; `savings` is a seed phrase), and whose own dex lists
 * BTC, ETH and SOL. On each network `main` holds two open BTC orders, `OID_1` and `OID_2`, with client ids
 * `CLOID_1` and `CLOID_2`.
 */
export function makeCancelRig(options: ToolContext["options"] = undefined): CancelRig {
  const fake = new FakeVenue()
  for (const state of [fake.mainnet, fake.testnet]) {
    state
      .account(OWNER)
      .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: OID_1, cloid: CLOID_1 })
      .addOpenOrder({ coin: "BTC", side: "A", price: "200", size: "1", oid: OID_2, cloid: CLOID_2 })
  }
  const clock = { now: fake.now }
  const stateDir = makeStateDir()
  stateDirs.push(stateDir)
  const env = { WEB3_TOOLS_WALLET_MAIN: HARDHAT_KEY_0, WEB3_TOOLS_WALLET_SAVINGS: ABANDON_PHRASE }
  const runtime = fakeRuntime(env, { now: () => clock.now })
  const seen = new Map<string, number>()
  const fetch: typeof fake.fetch = (url, init) => {
    const type = (JSON.parse(String(init.body)) as { type?: string }).type
    if (type !== undefined) {
      seen.set(type, (seen.get(type) ?? 0) + 1)
      rig.beforeInfo?.(type, seen.get(type) ?? 0)
    }
    return fake.fetch(url, init)
  }
  const tool = defineHyperliquidCancel({ fetch, env: {}, now: () => clock.now })
  const rig: CancelRig = {
    beforeInfo: undefined,
    fake,
    stateDir,
    runtime,
    clock,
    ctx: { cwd: process.cwd(), runtime, stateDir, ...(options && { options }) },
    tool,
    approve: (args) => approvalOf(tool, args, rig.ctx),
    async run(args) {
      const approval = await rig.approve(args)
      if (approval.refused) throw approval.refused
      await checkPin(tool, args, rig.ctx, approval.pin)
      return rig.invoke(args)
    },
    invoke: (args) => invoke(tool, args, rig.ctx),
    rows: () => readLedger(stateDir),
    posts: () => fake.requests.filter((request) => request.path === EXCHANGE_PATH),
  }
  return rig
}

/** The raw arguments of the cancel of `OID_1` and `OID_2` on testnet's BTC, by the wallet `main`. */
export function cancelArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { network: "testnet", account: "main", coin: "BTC", oids: [OID_1, OID_2], ...changes }
}

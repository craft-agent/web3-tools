import { rmSync } from "node:fs"
import type { z } from "zod"
import { approvalOf, checkPin, type Approval } from "../../entry/pin"
import { readLedger } from "../ledger/store"
import type { ToolRuntime } from "../runtime"
import { ABANDON_PHRASE, fakeRuntime, HARDHAT_KEY_0, makeStateDir } from "../signer/testing"
import { invoke, type ToolContext, type ToolSpec } from "../tool"
import { FakeVenue } from "./testing"
import { EXCHANGE_PATH } from "./testing.exchange"
import type { VenueDeps } from "./venue"

/** A venue write tool wired to a fake venue, a fresh state directory and a clock a test moves. */
export type VenueToolRig<I extends z.ZodObject<any>, O extends z.ZodObject<any>> = {
  fake: FakeVenue
  stateDir: string
  runtime: ToolRuntime
  /** The clock of the venue and the runtime, in milliseconds. */
  clock: { now: number }
  /** The call's context; a test may replace it between calls. */
  ctx: ToolContext
  tool: ToolSpec<I, O>
  /** Runs before every info request reaches the fake, with its `type` and how many of that type there have been, so a test can change the venue at an exact step of a call. */
  beforeInfo: ((type: string, count: number) => void) | undefined
  approve(args: unknown): Promise<Approval>
  /** The whole approval flow of a native entry point: gate and approval, the pin check, then the run. */
  run(args: unknown): Promise<z.output<O>>
  /** Runs the call without the approval flow, as an MCP client's call is. */
  invoke(args: unknown): Promise<z.output<O>>
  rows(): ReturnType<typeof readLedger>
  /** The posts the fake's exchange received, in order. */
  posts(): FakeVenue["requests"]
}

const stateDirs: string[] = []

/** Removes the state directories the rigs made. */
export function cleanVenueToolRigs(): void {
  for (const dir of stateDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

/**
 * `define` wired to a fake venue whose two networks know the wallets `main` (Hardhat's first key) and `savings` (a
 * seed phrase), a fresh state directory and a clock a test moves. The tool reads the fake through `fetch`, with an
 * empty environment, and the clock of the rig.
 */
export function makeVenueToolRig<I extends z.ZodObject<any>, O extends z.ZodObject<any>>(
  define: (deps: VenueDeps) => ToolSpec<I, O>,
  options: ToolContext["options"] = undefined,
): VenueToolRig<I, O> {
  const fake = new FakeVenue()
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
  const tool = define({ fetch, env: {}, now: () => clock.now })
  const rig: VenueToolRig<I, O> = {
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

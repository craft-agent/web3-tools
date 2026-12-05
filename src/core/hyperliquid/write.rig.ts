import { readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ledgerRowSchema, type LedgerRow } from "../ledger/rows"
import { readLedger } from "../ledger/store"
import type { ToolContext, ToolSpec } from "../tool"
import type { WriteRequest } from "../write/run"
import type { L1Action } from "./action"
import { FakeVenue } from "./testing"
import { EXCHANGE_PATH } from "./testing.exchange"
import { runVenueWrite, venueEnv, type VenueWriteResult } from "./write"
import type { VenueEnv, VenuePlan } from "./write.driver"
import { CANCEL, OPEN_ORDER_OID, OWNER, SENDER, walletOf } from "./write.fixtures"

/** The write tool a rig runs as: an administrative one, so that the person is asked. */
export const SPEC: Pick<ToolSpec, "id" | "class"> = { id: "web3_hyperliquid_test", class: "administrative" }

/** A venue write wired to a fake exchange and a clock a test moves, with the wallet `main` and a fresh state directory. */
export type VenueRig = {
  fake: FakeVenue
  stateDir: string
  /** The clock of the venue and the runtime, in milliseconds. */
  clock: { now: number }
  ctx: ToolContext
  env: VenueEnv
  /** What the fake's exchange received, in order. */
  posts(): FakeVenue["requests"]
  /** The ledger's rows as the file holds them now, read without the lock (a post may be under way, which holds it). */
  rowsOnDisk(): Promise<LedgerRow[]>
  rows(): ReturnType<typeof readLedger>
  /** Runs the write for `plan`; `rebuilt` is what the call builds again under the lock (the plan itself by default). */
  run(plan?: VenuePlan, rebuilt?: VenuePlan): Promise<VenueWriteResult>
  /** Removes the state directory. */
  clean(): Promise<void>
}

/** The plan that cancels `action` as `main` on `network`. */
export function planOf(action: L1Action = CANCEL, network: HyperliquidNetworkKey = "testnet"): VenuePlan {
  return { sender: SENDER, network, action, ledger: { kind: "cancel", recipient: OWNER, token: null, amount: "0" } }
}

/** What a rig is set up with: a step that runs before every request reaches the fake, and the call's cancellation. */
export type VenueRigOptions = {
  beforePost?: () => Promise<void>
  signal?: AbortSignal
  options?: ToolContext["options"]
}

/**
 * A rig whose testnet knows `main` and holds its open order 1001 (BTC). `beforePost` lets a test look at the world at
 * the moment of a post.
 */
export function venueRig({ beforePost, signal, options }: VenueRigOptions = {}): VenueRig {
  const fake = new FakeVenue()
  fake.testnet.account(OWNER).addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: OPEN_ORDER_OID })
  const clock = { now: fake.now }
  const wallet = walletOf(() => clock.now)
  const { stateDir } = wallet
  const ctx: ToolContext = {
    cwd: process.cwd(),
    runtime: wallet.runtime,
    stateDir,
    ...(signal && { signal }),
    ...(options && { options }),
  }
  const fetch: typeof fake.fetch = async (url, init) => {
    await beforePost?.()
    return fake.fetch(url, init)
  }
  const env = venueEnv("testnet", ctx, { fetch, env: {}, now: () => clock.now })
  const request = (plan: VenuePlan, rebuilt: VenuePlan): WriteRequest<VenuePlan> => ({
    prompt: "Cancel an order.",
    confirmed: plan,
    rebuild: async () => ({ plan: rebuilt, check: async () => {} }),
  })
  return {
    fake,
    stateDir,
    clock,
    ctx,
    env,
    posts: () => fake.requests.filter((entry) => entry.path === EXCHANGE_PATH),
    async rowsOnDisk() {
      const text = await readFile(join(stateDir, "ledger", "ledger.jsonl"), "utf8").catch(() => "")
      return text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => ledgerRowSchema.parse(JSON.parse(line)))
    },
    rows: () => readLedger(stateDir),
    run: (plan = planOf(), rebuilt = plan) => runVenueWrite(SPEC, ctx, env, request(plan, rebuilt)),
    clean: () => rm(stateDir, { recursive: true, force: true }),
  }
}

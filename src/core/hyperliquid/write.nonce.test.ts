import { afterEach, describe, expect, test } from "bun:test"
import { isAbortError, ToolError } from "../errors"
import { withLedger } from "../ledger/store"
import { hashOf } from "../ledger/testing"
import type { NewLedgerRow } from "../ledger/rows"
import { ACTION_VALIDITY_MS } from "./write.driver"
import { runVenueWrite, venueEnv } from "./write"
import { CANCEL, OWNER } from "./write.fixtures"
import { planOf, SPEC, venueRig, type VenueRig, type VenueRigOptions } from "./write.rig"

const rigs: VenueRig[] = []

function rigOf(options?: VenueRigOptions): VenueRig {
  const rig = venueRig(options)
  rigs.push(rig)
  return rig
}

afterEach(async () => {
  await Promise.all(rigs.splice(0).map((rig) => rig.clean()))
})

const OTHER_SENDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const AHEAD = 5_000

/** A row of the venue's family that an earlier call left, with the nonce, sender and network given. */
function earlier(n: number, nonce: number, overrides: Partial<NewLedgerRow> = {}): NewLedgerRow {
  return {
    family: "hyperliquid",
    chain: "testnet",
    sender: OWNER,
    recipient: OWNER,
    kind: "cancel",
    token: null,
    amount: "0",
    hash: hashOf(n),
    nonce: String(nonce),
    last_valid_height: null,
    ...overrides,
  }
}

async function seed(rig: VenueRig, ...rows: NewLedgerRow[]): Promise<void> {
  await withLedger(
    rig.stateDir,
    () => rig.clock.now,
    async (ledger) => {
      for (const row of rows) await ledger.add(row)
    },
  )
}

/** The nonce and the expiry the fake's exchange was posted at its `n`-th post. */
function postedAt(rig: VenueRig, n: number): { nonce: number; expiresAfter: number } {
  return rig.posts()[n]!.body as { nonce: number; expiresAfter: number }
}

describe("the nonce and the expiry of a venue write", () => {
  test("the nonce is the clock's time in milliseconds and the action expires a minute later", async () => {
    const rig = rigOf()
    const { row } = await rig.run()
    expect(row.nonce).toBe(String(rig.clock.now))
    expect(postedAt(rig, 0)).toMatchObject({ nonce: rig.clock.now, expiresAfter: rig.clock.now + ACTION_VALIDITY_MS })
    expect(ACTION_VALIDITY_MS).toBe(60_000)
  })

  test("a clock that stands still or runs behind gives one above the highest nonce the ledger holds", async () => {
    const rig = rigOf()
    const start = rig.clock.now
    await rig.run()
    await rig.run()
    rig.clock.now = start - 10_000
    await rig.run()
    rig.clock.now = start + 7_000
    await rig.run()

    expect((await rig.rows()).map((row) => row.nonce)).toEqual([start, start + 1, start + 2, start + 7_000].map(String))
    expect(rig.fake.testnet.exchange.nonces(OWNER)).toEqual([start, start + 1, start + 2, start + 7_000])
    expect(postedAt(rig, 1).expiresAfter).toBe(start + 1 + ACTION_VALIDITY_MS)
  })

  test("the floor counts a row of any outcome, in any case of the sender", async () => {
    const rig = rigOf()
    const ahead = rig.clock.now + AHEAD
    await withLedger(
      rig.stateDir,
      () => rig.clock.now,
      async (ledger) => {
        const rejected = await ledger.add(earlier(1, ahead - 2, { sender: OWNER.toLowerCase() }))
        await ledger.settle(rejected.id, { outcome: "rejected" })
        const confirmed = await ledger.add(earlier(2, ahead - 1))
        await ledger.settle(confirmed.id, { outcome: "confirmed" })
      },
    )
    await rig.run()
    expect((await rig.rows()).at(-1)?.nonce).toBe(String(ahead))
  })

  test("another network, another sender and another family keep floors of their own", async () => {
    const rig = rigOf()
    await seed(
      rig,
      earlier(1, rig.clock.now + AHEAD, { chain: "mainnet" }),
      earlier(2, rig.clock.now + AHEAD, { sender: OTHER_SENDER }),
      earlier(3, rig.clock.now + AHEAD, { family: "evm", chain: "ethereum" }),
    )
    await rig.run()
    expect((await rig.rows()).at(-1)?.nonce).toBe(String(rig.clock.now))
  })

  test("a call after one with no answer still posts, and takes a higher nonce", async () => {
    const rig = rigOf()
    rig.fake.testnet.exchange.inject("dropped", { once: true })
    const first = await rig.run()
    const second = await rig.run()

    expect(first.outcome).toBe("unknown")
    expect(second.outcome).toBe("confirmed")
    expect(rig.posts()).toHaveLength(2)
    expect(Number(second.row.nonce)).toBe(Number(first.row.nonce) + 1)
    expect((await rig.rows()).map((row) => row.outcome)).toEqual(["unknown", "confirmed"])
  })
})

describe("what must still be true when a venue write runs", () => {
  test("a plan that changed under the lock is stale: nothing is signed, recorded or posted", async () => {
    const rig = rigOf()
    const other = planOf({ type: "cancel", cancels: [{ asset: 0, oid: 1002 }] })
    const error = await rig.run(planOf(), other).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ToolError)
    expect(error).toMatchObject({ code: "stale" })
    expect(rig.posts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })

  test.each([
    ["the network", planOf(CANCEL, "mainnet")],
    ["the sender", { ...planOf(), sender: { ...planOf().sender, address: OTHER_SENDER } }],
  ])("a plan with another %s is stale too", async (_what, changed) => {
    const rig = rigOf()
    await expect(rig.run(planOf(), changed)).rejects.toMatchObject({ code: "stale" })
    expect(rig.posts()).toHaveLength(0)
  })

  test("the same action built again, its numbers written another way, is the plan that was approved", async () => {
    const rig = rigOf()
    const again = planOf({ type: "cancel", cancels: [{ asset: 0, oid: 1001 }] })
    await expect(rig.run(planOf(), again)).resolves.toMatchObject({ outcome: "confirmed" })
  })

  test("a plan for a network other than the venue's is refused before anything is written", async () => {
    const rig = rigOf()
    const plan = planOf(CANCEL, "mainnet")
    await expect(rig.run(plan)).rejects.toMatchObject({ code: "internal_error" })
    expect(await rig.rows()).toEqual([])
    expect(rig.fake.requests).toHaveLength(0)
  })

  test("a call cancelled before the lock is taken signs nothing and posts nothing", async () => {
    const rig = rigOf({ signal: AbortSignal.abort() })
    expect(isAbortError(await rig.run().catch((caught: unknown) => caught))).toBe(true)
    expect(await rig.rows()).toEqual([])
    expect(rig.fake.requests).toHaveLength(0)
  })

  test("sends_per_hour neither stops a venue write nor counts it", async () => {
    const rig = rigOf({ options: { sends_per_hour: 1 } })
    await seed(rig, earlier(1, 1, { family: "evm", chain: "ethereum" }))
    for (let call = 0; call < 3; call++) await expect(rig.run()).resolves.toMatchObject({ outcome: expect.any(String) })
    expect(rig.posts()).toHaveLength(3)
  })

  test("the person is asked first where the class needs it, and a refusal posts nothing", async () => {
    const rig = rigOf()
    const asked: string[] = []
    const confirm = async ({ message }: { message: string }) => {
      asked.push(message)
      return false
    }
    const ctx = { ...rig.ctx, confirm }
    const plan = planOf()
    const error = await runVenueWrite(SPEC, ctx, rig.env, {
      prompt: "Cancel order 1001?",
      confirmed: plan,
      rebuild: async () => ({ plan, check: async () => {} }),
    }).catch((caught: unknown) => caught)

    expect(asked).toEqual(["Cancel order 1001?"])
    expect(error).toMatchObject({ code: "declined" })
    expect(rig.posts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })
})

describe("venueEnv", () => {
  test("is the venue of the network the key names, with the runtime's state directory and its clock by default", () => {
    const rig = rigOf()
    const env = venueEnv("mainnet", rig.ctx, { env: {} })
    expect(env.venue.network.key).toBe("mainnet")
    expect(env.stateDir).toBe(rig.stateDir)
    expect(env.runtime).toBe(rig.env.runtime)
    expect(env.venue.now()).toBe(rig.env.runtime.now())
    expect(venueEnv("testnet", rig.ctx, { env: {}, now: () => 5 }).venue.now()).toBe(5)
  })

  test("refuses a network that is not in the table, and a call without a runtime or an absolute state directory", () => {
    const rig = rigOf()
    expect(() => venueEnv("devnet", rig.ctx, {})).toThrow(expect.objectContaining({ code: "invalid_argument" }))
    for (const ctx of [{ cwd: "/" }, { ...rig.ctx, stateDir: "state" }, { ...rig.ctx, runtime: undefined }]) {
      expect(() => venueEnv("testnet", ctx, {})).toThrow(expect.objectContaining({ code: "internal_error" }))
    }
  })
})

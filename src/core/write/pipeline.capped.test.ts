import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { rm } from "node:fs/promises"
import { withLedger } from "../ledger/store"
import { hashOf, RECIPIENT, SENDER } from "../ledger/testing"
import { fakeRuntime, makeStateDir } from "../signer/testing"
import type { ToolContext } from "../tool"
import { writeUnderLock, type WriteDriver } from "./pipeline"
import { NOW } from "./testing"
import type { WriteEnv, WritePlan } from "./types"

let stateDir: string
let env: WriteEnv
let ctx: ToolContext

beforeEach(() => {
  stateDir = makeStateDir()
  const runtime = fakeRuntime({}, { now: () => NOW })
  env = { runtime, stateDir }
  ctx = { cwd: process.cwd(), runtime, stateDir, options: { sends_per_hour: 1 } }
})

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true })
})

const plan: WritePlan = {
  sender: { label: "main", index: null, address: SENDER },
  ledger: { kind: "native", recipient: RECIPIENT, token: null, amount: "1" },
}

function driverOf(capped?: boolean): WriteDriver<WritePlan> {
  return {
    family: "evm",
    chain: "ethereum",
    ...(capped === undefined ? {} : { capped }),
    resolveOpenRows: async () => {},
    isSamePlan: () => true,
    sign: async () => ({ hash: hashOf(2), nonce: "1", last_valid_height: null, broadcast: async () => undefined }),
  }
}

async function seedRow(): Promise<void> {
  await withLedger(stateDir, env.runtime.now, async (ledger) => {
    await ledger.add({
      family: "evm",
      chain: "ethereum",
      sender: SENDER,
      ...plan.ledger,
      hash: hashOf(1),
      nonce: "0",
      last_valid_height: null,
    })
  })
}

const rebuild = async () => ({ plan, check: async () => {} })

describe("the cap of sends per hour", () => {
  test("is checked unless the driver says it is not", async () => {
    await seedRow()
    for (const capped of [undefined, true]) {
      await expect(writeUnderLock(plan, rebuild, driverOf(capped), env, ctx)).rejects.toMatchObject({
        code: "rate_limited",
      })
    }
  })

  test("is skipped for a driver that is not capped, which then writes its row", async () => {
    await seedRow()
    const sent = await writeUnderLock(plan, rebuild, driverOf(false), env, ctx)
    expect(sent.row.hash).toBe(hashOf(2))
  })
})

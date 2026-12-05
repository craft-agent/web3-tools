import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CCTP_MESSENGER_V2 } from "../chains/cctp"
import { hashOfRaw } from "../evm/send.testing"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { holdsKeyMaterial } from "../signer/testing"
import type { LedgerRow } from "../ledger/store"
import { WAIT_POLL_MS } from "../write/wait"
import { allow, approveArgs, cleanRigs, depositArgs, makeDepositRig, type DepositRig } from "./deposit.testing"

afterEach(cleanRigs)

/** A rig that holds the allowance a deposit of 10 USDC needs. */
function approvedRig(options: Parameters<typeof makeDepositRig>[0] = {}): DepositRig {
  const rig = makeDepositRig(options)
  allow(rig, 10_000_000n)
  return rig
}

/** The rows of the ledger's file as they are now, read without its lock, which the write in progress holds. */
function ledgerOf(rig: DepositRig): LedgerRow[] {
  const text = readFileSync(`${rig.stateDir}/ledger/ledger.jsonl`, "utf8")
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as LedgerRow)
}

describe("running a deposit", () => {
  test("writes the ledger row before the broadcast, under the hash the signed transaction will have, and settles it", async () => {
    const rig = approvedRig()
    const seen: { rows: LedgerRow[]; raw: string }[] = []
    rig.beforeRequest = (method, params) => {
      if (method === "eth_sendRawTransaction") seen.push({ rows: ledgerOf(rig), raw: String(params[0]) })
    }

    const result = await rig.run(depositArgs())

    expect(seen).toHaveLength(1)
    expect(seen[0]?.rows).toMatchObject([{ kind: "deposit", outcome: "unknown", hash: hashOfRaw(seen[0]!.raw) }])
    expect(await rig.rows()).toMatchObject([{ id: result.ledger_row, hash: result.hash, outcome: "confirmed" }])
  })

  test("returns the transaction, the balance credited, the least that arrives and a note that the credit is not waited for", async () => {
    const rig = approvedRig()
    const result = await rig.run(depositArgs({ to: "spot" }))
    const [row] = await rig.rows()

    expect(result).toEqual({
      network: "testnet",
      chain: "base-sepolia",
      kind: "deposit",
      from: HARDHAT_ADDRESS_0,
      hash: row!.hash,
      outcome: "confirmed",
      ledger_row: row!.id,
      block: "101",
      explorer: `https://sepolia.basescan.org/tx/${row!.hash}`,
      amount: "10",
      credits: "spot",
      arrives_at_least: "9.7",
      note: expect.stringContaining("The transaction landing is the burn"),
    })
    expect(result.note).toContain("usually within a minute or two")
    expect(result.note).toContain("nothing here waits for that")
    expect(result.note).toContain("web3_hyperliquid_read (methods ledger and account) on this network")
    expect(row).toMatchObject({
      family: "evm",
      kind: "deposit",
      sender: HARDHAT_ADDRESS_0,
      recipient: HARDHAT_ADDRESS_0,
      amount: "10000000",
      outcome: "confirmed",
    })
  })

  test("a revert on the chain is failed, and one the network holds without a result is pending, both with the least that arrives", async () => {
    const reverted = approvedRig()
    reverted.fake.chain.revertWhen = () => true
    expect(await reverted.run(depositArgs())).toMatchObject({ outcome: "failed", arrives_at_least: "9.7" })
    const held = approvedRig()
    held.fake.chain.failSend({ transport: "timeout", accepted: true })
    held.mineAtMs = undefined
    expect(await held.run(depositArgs())).toMatchObject({ outcome: "pending", block: null, arrives_at_least: "9.7" })
    expect(await held.rows()).toMatchObject([{ kind: "deposit", outcome: "unknown" }])
  })

  test("asks the person where the harness has a form to ask with, saying both ceilings, and declining sends nothing", async () => {
    const rig = approvedRig()
    const asked: { tool: string; message: string }[] = []
    rig.ctx = {
      ...rig.ctx,
      confirm: async (request) => {
        asked.push(request)
        return false
      },
    }
    await expect(rig.invoke(depositArgs())).rejects.toMatchObject({ code: "declined" })
    expect(asked).toHaveLength(1)
    expect(asked[0]?.tool).toBe("web3_hyperliquid_deposit")
    expect(asked[0]?.message).toBe(
      `Deposit 10 USDC from Base Sepolia to Hyperliquid testnet for ${HARDHAT_ADDRESS_0}, with Circle's fee at most 0.3 USDC and a transaction fee of at most 200000000000000 wei`,
    )
    expect(rig.broadcasts()).toHaveLength(0)
    expect(await rig.rows()).toEqual([])
  })

  test("leaves no key or signed transaction in the result, the ledger or an error", async () => {
    const rig = approvedRig()
    const result = await rig.run(depositArgs())
    const raw = rig.broadcasts()[0]!
    expect(holdsKeyMaterial(result)).toBe(false)
    expect(JSON.stringify(result)).not.toContain(raw)
    const file = readFileSync(`${rig.stateDir}/ledger/ledger.jsonl`, "utf8")
    expect(file).not.toContain(raw.slice(2, 60))
    expect(holdsKeyMaterial(file)).toBe(false)
  })
})

describe("a deposit after its approval", () => {
  test("waits for an approval the node still holds, and says so as the EVM tools do", async () => {
    const rig = makeDepositRig()
    rig.fake.chain.failSend({ transport: "timeout", accepted: true })
    rig.mineAtMs = undefined
    const approved = await rig.run(approveArgs())
    expect(approved.outcome).toBe("pending")

    const approval = await rig.approve(depositArgs())
    expect(approval.refused).toMatchObject({ code: "stale" })
    expect(approval.refused?.message).toContain(approved.hash)
    expect(approval.refused?.message).toContain("still waiting to land")
    await expect(rig.invoke(depositArgs())).rejects.toMatchObject({ code: "stale" })
    expect(rig.broadcasts()).toHaveLength(1)
  })

  test("runs once the approval has landed, on the next nonce", async () => {
    const rig = makeDepositRig()
    rig.fake.chain.failSend({ transport: "timeout", accepted: true })
    rig.mineAtMs = undefined
    await rig.run(approveArgs())
    rig.fake.chain.mine()
    rig.mineAtMs = WAIT_POLL_MS

    const result = await rig.run(depositArgs())

    expect(result.outcome).toBe("confirmed")
    expect((await rig.rows()).map((row) => [row.kind, row.nonce, row.outcome])).toEqual([
      ["approve", "0", "confirmed"],
      ["deposit", "1", "confirmed"],
    ])
    expect(rig.fake.chain.receiptOf(result.hash)!.tx.to.toLowerCase()).toBe(CCTP_MESSENGER_V2.testnet.toLowerCase())
  })
})

describe("sends_per_hour", () => {
  test("counts an approval and a deposit alike, each as a write that leaves the wallet", async () => {
    const rig = makeDepositRig({ options: { sends_per_hour: 2 } })
    expect((await rig.run(approveArgs())).outcome).toBe("confirmed")
    expect((await rig.run(depositArgs())).outcome).toBe("confirmed")
    expect((await rig.approve(depositArgs())).refused).toMatchObject({ code: "rate_limited" })
    expect((await rig.approve(approveArgs({ amount: "1" }))).refused).toMatchObject({ code: "rate_limited" })
    await expect(rig.tool.execute(rig.tool.input.parse(depositArgs()), rig.ctx)).rejects.toMatchObject({
      code: "rate_limited",
    })
    expect(rig.broadcasts()).toHaveLength(2)
  })

  test("a limit of one lets the approval through and holds the deposit", async () => {
    const rig = makeDepositRig({ options: { sends_per_hour: 1 } })
    await rig.run(approveArgs())
    await expect(rig.run(depositArgs())).rejects.toMatchObject({ code: "rate_limited" })
    expect(rig.broadcasts()).toHaveLength(1)
  })
})

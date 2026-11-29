import { beforeEach, describe, expect, test } from "bun:test"
import { TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { encodeCall } from "./abi.codec"
import { parseSignature } from "./abi.signature"
import { resetVerifiedCache } from "./abi.sources"
import { ALICE, BOB, setupTransaction, transferData, TX_BLOCK } from "./read.transaction.fixtures"

beforeEach(resetVerifiedCache)

/** A failed transfer of `amount`, which Alice's balance of `held` cannot cover (or can, when it is as large). */
function failedTransfer(held: bigint, amount = 100n) {
  const rig = setupTransaction()
  rig.fake.addErc20(TOKEN_ADDRESS, { balances: { [ALICE]: held } })
  const hash = rig.add({ to: TOKEN_ADDRESS, data: transferData(BOB, amount), status: 0, gasUsed: 30_000n })
  return { ...rig, hash }
}

describe("transaction: why it failed", () => {
  test("a replay at the block before its own gives the reason, marked as a replay", async () => {
    const { fake, read, hash } = failedTransfer(5n)
    fake.requests.length = 0

    const transaction = await read(hash)

    expect(transaction).toMatchObject({
      status: "failed",
      fee: { total: "0.0006 ETH" },
      revert: {
        replayed: true,
        state_block: "94",
        reason: { source: "known", kind: "error", message: "ERC20: transfer amount exceeds balance" },
        note: expect.stringContaining("not at the transaction's position in block 95"),
      },
      balance_changes: { native: [{ address: ALICE, change: "-0.0006 ETH" }], tokens: [] },
    })
    const replay = fake.requestsOf("eth_call").filter(([, block]) => block === "0x5e")
    expect(replay).toEqual([
      [{ from: ALICE, to: TOKEN_ADDRESS, data: transferData(BOB, 100n), value: "0x0", gas: "0xea60" }, "0x5e"],
    ])
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5f", "0x5e"]))
  })

  test("a custom error of the contract's verified ABI is named", async () => {
    const { fake, services, read, hash } = failedTransfer(5n)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const data = encodeCall(parseSignature("Denied(address)"), [ALICE])
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted", data } })

    expect((await read(hash)).revert?.reason).toMatchObject({
      source: "verified",
      kind: "custom",
      name: "Denied",
      args: [{ name: "who", value: ALICE }],
    })
  })

  test("a replay that does not revert says so, with no reason", async () => {
    const { read, hash } = failedTransfer(1_000n)
    expect((await read(hash)).revert).toMatchObject({
      reason: null,
      replayed: true,
      state_block: "94",
      note: expect.stringContaining("did not revert"),
    })
  })

  test("a revert the node gives no data for is a reason of null, and says so", async () => {
    const { fake, read, hash } = failedTransfer(5n)
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted" } })
    expect((await read(hash)).revert).toMatchObject({ reason: null, note: expect.stringContaining("no revert data") })
  })

  test("a replay that could not run is a reason of null, never a failure of the read", async () => {
    const { fake, read, hash } = failedTransfer(5n)
    fake.historyFrom = Number(TX_BLOCK)
    const transaction = await read(hash)
    expect(transaction.status).toBe("failed")
    expect(transaction.revert).toMatchObject({
      reason: null,
      replayed: true,
      note: expect.stringContaining("could not run"),
    })
  })

  test("a transaction that succeeded has no revert", async () => {
    const { add, read } = setupTransaction()
    expect(await read(add())).not.toHaveProperty("revert")
  })

  test("a failed creation is replayed without a recipient", async () => {
    const { fake, add, read } = setupTransaction()
    const hash = add({ to: null, creates: TOKEN_ADDRESS, data: "0x6080", status: 0 })
    fake.requests.length = 0
    expect((await read(hash)).revert).toMatchObject({ replayed: true })
    const [[call]] = fake.requestsOf("eth_call") as [[Record<string, unknown>]]
    expect(call).not.toHaveProperty("to")
  })
})

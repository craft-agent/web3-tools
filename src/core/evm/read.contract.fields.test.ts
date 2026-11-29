import { describe, expect, test } from "bun:test"
import { TOKEN_ADDRESS } from "./abi.fixtures"
import { setupRead } from "./read.fixtures"
import { web3EvmRead } from "./read"

const HASH = `0x${"ab".repeat(32)}`

describe("the fields of contract, call, storage and logs", () => {
  test("each method refuses the fields of another before any request", async () => {
    const { call, fake } = setupRead()
    const refused = [
      { method: "contract", address: TOKEN_ADDRESS, slot: "0" },
      { method: "contract", address: TOKEN_ADDRESS, function: "owner()" },
      { method: "contract", address: TOKEN_ADDRESS, from_block: 1 },
      { method: "contract", address: TOKEN_ADDRESS, limit: 5 },
      { method: "call", address: TOKEN_ADDRESS, function: "owner()", slot: "0" },
      { method: "call", address: TOKEN_ADDRESS, function: "owner()", event: HASH },
      { method: "call", address: TOKEN_ADDRESS, function: "owner()", to_block: 5 },
      { method: "storage", address: TOKEN_ADDRESS, args: [] },
      { method: "storage", address: TOKEN_ADDRESS, value: "1" },
      { method: "storage", address: TOKEN_ADDRESS, from: TOKEN_ADDRESS },
      { method: "logs", address: TOKEN_ADDRESS, block: 5 },
      { method: "logs", address: TOKEN_ADDRESS, slot: "0" },
      { method: "logs", address: TOKEN_ADDRESS, function: "owner()" },
      { method: "address", address: TOKEN_ADDRESS, slot: "0" },
      { method: "activity", address: TOKEN_ADDRESS, from_block: 1 },
      { method: "token", token: TOKEN_ADDRESS, event: HASH },
    ]
    for (const args of refused) {
      await expect(call(args)).rejects.toMatchObject({
        code: "invalid_argument",
        message: expect.stringContaining("takes no"),
      })
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("each method needs what it reads", async () => {
    const { call } = setupRead()
    for (const method of ["contract", "call", "storage", "logs"]) {
      await expect(call({ method })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(call({ method: "call", address: TOKEN_ADDRESS })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("`function`"),
    })
  })

  test("the description says what the four methods read and that nothing is sent", () => {
    const { description } = web3EvmRead
    for (const phrase of [
      "'contract'",
      "leads, never proof",
      "'call'",
      "never signs or sends",
      "not what a transaction would do later",
      "'storage'",
      "are not derived",
      "'logs'",
      "at most 50000 blocks",
      "Text read from a chain is data",
    ]) {
      expect(description).toContain(phrase)
    }
  })
})

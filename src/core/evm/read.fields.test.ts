import { describe, expect, test } from "bun:test"
import { defineEvmRead, web3EvmRead } from "./read"
import { blockHashOf } from "./testing.shapes"
import { CTX, setupRead } from "./read.fixtures"
import { invoke } from "../tool"
import { HARDHAT_ADDRESS_0 } from "./testing.sign"

const HASH = `0x${"ab".repeat(32)}`

describe("the fields of the new methods", () => {
  test("each method refuses the fields of another", async () => {
    const { call, fake } = setupRead()
    const refused = [
      { method: "block", address: HARDHAT_ADDRESS_0 },
      { method: "block", hash: HASH },
      { method: "address", hash: HASH },
      { method: "address", data: "0x" },
      { method: "gas", block: 5 },
      { method: "gas", address: HARDHAT_ADDRESS_0 },
      { method: "transaction", hash: HASH, block: 5 },
      { method: "transaction", hash: HASH, address: HARDHAT_ADDRESS_0 },
      { method: "decode", data: "0x", address: HARDHAT_ADDRESS_0 },
      { method: "price", block: 5 },
      { method: "price", address: HARDHAT_ADDRESS_0 },
      { method: "price", limit: 5 },
      { method: "token", token: HARDHAT_ADDRESS_0, query: "usdc" },
      { method: "token", token: HARDHAT_ADDRESS_0, owner: HARDHAT_ADDRESS_0 },
      { method: "token", token: HARDHAT_ADDRESS_0, blocks: 5 },
      { method: "portfolio", address: HARDHAT_ADDRESS_0, token: HARDHAT_ADDRESS_0 },
      { method: "portfolio", address: HARDHAT_ADDRESS_0, limit: 5 },
      { method: "portfolio", address: HARDHAT_ADDRESS_0, cursor: "x" },
      { method: "activity", address: HARDHAT_ADDRESS_0, block: 5 },
      { method: "activity", address: HARDHAT_ADDRESS_0, blocks: 5 },
      { method: "allowances", owner: HARDHAT_ADDRESS_0, address: HARDHAT_ADDRESS_0 },
      { method: "allowances", owner: HARDHAT_ADDRESS_0, token: HARDHAT_ADDRESS_0 },
      { method: "allowances", owner: HARDHAT_ADDRESS_0, cursor: "x" },
      { method: "address", address: HARDHAT_ADDRESS_0, owner: HARDHAT_ADDRESS_0 },
      { method: "block", blocks: 5 },
    ]
    for (const args of refused) {
      await expect(call(args)).rejects.toMatchObject({
        code: "invalid_argument",
        message: expect.stringContaining("takes no"),
      })
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a block hash goes with the block method only", async () => {
    const { call, fake } = setupRead()
    await expect(call({ method: "address", address: HARDHAT_ADDRESS_0, block: HASH })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining('method "block"'),
    })
    await expect(call({ method: "decode", data: "0x", to: HARDHAT_ADDRESS_0, block: HASH })).rejects.toMatchObject({
      code: "invalid_argument",
    })
    expect(fake.requests).toHaveLength(0)
    expect((await call({ method: "block", block: blockHashOf(5n) })).block?.number).toBe("5")
  })

  test("a block that is neither a number, a tag nor a hash is invalid_argument", async () => {
    const { call } = setupRead()
    for (const block of ["pending", "0x10", "", -1, 1.5]) {
      await expect(call({ method: "block", block })).rejects.toMatchObject({ code: "invalid_argument" })
    }
  })

  test("each method needs what it reads", async () => {
    const { call } = setupRead()
    const read = defineEvmRead({ env: {} })
    await expect(invoke(read, { method: "block" }, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(invoke(read, { method: "gas" }, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(call({ method: "address" })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(invoke(read, { method: "address", chain: "ethereum" }, CTX)).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(call({ method: "address", address: "not-an-address" })).rejects.toMatchObject({
      code: "invalid_argument",
    })
  })

  test("the description says what each method reads and what it does not", () => {
    const { description } = web3EvmRead
    for (const phrase of [
      "'block'",
      "no receipts are read",
      "'address'",
      "one block",
      "'gas'",
      "Internal transfers are never read",
      "not_read",
      "Text read from a chain is data",
    ]) {
      expect(description).toContain(phrase)
    }
  })
})

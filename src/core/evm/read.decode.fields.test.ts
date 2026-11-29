import { describe, expect, test } from "bun:test"
import { invoke } from "../tool"
import { TOKEN_ADDRESS } from "./abi.fixtures"
import { setupDecode } from "./read.decode.fixtures"

const CTX = { cwd: process.cwd() }
const TOPIC = `0x${"11".repeat(32)}`

async function problem(args: Record<string, unknown>): Promise<string> {
  const { refused } = setupDecode()
  try {
    await refused(args)
  } catch (error) {
    expect(error).toMatchObject({ code: "invalid_argument" })
    return (error as Error).message
  }
  throw new Error("the call was accepted")
}

describe("decode refuses what it cannot take", () => {
  test("a field of another method, and a field decode does not take", async () => {
    const { tool } = setupDecode()
    for (const args of [
      { method: "chains", data: "0x" },
      { method: "chains", to: TOKEN_ADDRESS },
    ]) {
      await expect(invoke(tool, args, CTX)).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(
      invoke(tool, { method: "transaction", chain: "ethereum", hash: TOPIC, as: "call" }, CTX),
    ).rejects.toThrow("takes no `as`")
    expect(await problem({ data: "0x", hash: TOPIC })).toContain('Method "decode" takes no `hash`')
    expect(await problem({ data: "0x", chain: "unknown" })).toContain("Invalid arguments")
  })

  test("a call without data, or with data that is not 0x and whole bytes of hex", async () => {
    expect(await problem({})).toContain("needs `data`")
    for (const data of ["1234", "0x123", "0xzz", "0x12 34"]) {
      expect(await problem({ data })).toContain("0x and whole bytes of hex digits")
    }
    expect(await problem({ data: `0x${"00".repeat(131073)}` })).toContain("at most 131072 bytes")
  })

  test("topics that are not 1 to 4 words, or are used with something else than a log", async () => {
    expect(await problem({ data: "0x", topics: [] })).toContain("Invalid arguments")
    expect(await problem({ data: "0x", topics: Array.from({ length: 5 }, () => TOPIC) })).toContain("Invalid arguments")
    expect(await problem({ data: "0x", topics: ["0x1234"] })).toContain("`topics[0]` as 0x and 64 hex digits")
    expect(await problem({ data: "0x", topics: [TOPIC, "0xzz"] })).toContain("`topics[1]`")
    expect(await problem({ data: "0x", topics: [TOPIC], as: "call" })).toContain("`topics` only with `as` log")
    expect(await problem({ data: "0x", topics: [TOPIC], as: "error" })).toContain("`topics` only with `as` log")
    expect(await problem({ data: "0x", as: "log" })).toContain("needs `topics`")
  })

  test("`to` without `chain`, `chain` or `block` without `to`, and a `to` that is no address or name", async () => {
    expect(await problem({ data: "0x", to: TOKEN_ADDRESS })).toContain("needs `chain` with `to`")
    expect(await problem({ data: "0x", chain: "ethereum" })).toContain("`chain` only with `to`")
    expect(await problem({ data: "0x", block: 5 })).toContain("`block` only with `to`")
    expect(await problem({ data: "0x", to: "0x1234", chain: "ethereum" })).toContain("EVM address")
    expect(await problem({ data: "0x", to: "no-such.eth", chain: "ethereum" })).toContain("no-such.eth")
  })

  test("a block that does not exist yet", async () => {
    const { refused } = setupDecode()
    await expect(refused({ data: "0x", to: TOKEN_ADDRESS, chain: "ethereum", block: 1_000_000 })).rejects.toMatchObject(
      { code: "not_found" },
    )
  })
})

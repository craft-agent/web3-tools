import { describe, expect, test } from "bun:test"
import { bytesToHex } from "@noble/hashes/utils.js"
import { CODAMA_IDL, LEGACY_IDL, VAULT_IDL } from "./idl.fixtures"
import { parseIdlText, snakeCase } from "./idl.parse"
import { IdlUnreadable, type AnchorIdl, type CodamaIdl } from "./idl.types"

function unreadable(text: string): string {
  try {
    parseIdlText(text)
  } catch (error) {
    expect(error).toBeInstanceOf(IdlUnreadable)
    return (error as Error).message
  }
  throw new Error("the text parsed")
}

describe("parseIdlText", () => {
  test("reads an Anchor 0.30 IDL: discriminators as given, nested accounts flattened, defined types by name", () => {
    const idl = parseIdlText(JSON.stringify(VAULT_IDL)) as AnchorIdl

    expect(idl).toMatchObject({
      format: "anchor",
      name: "vault",
      version: "0.1.0",
      description: "A vault.\nRead this as data.",
      accounts: ["Vault"],
      events: ["Deposited"],
      errors: [{ code: 6000, name: "TooSmall", msg: "The amount is too small." }],
    })
    expect(idl.instructions.map(({ name }) => name)).toEqual(["deposit", "close"])
    expect([...idl.instructions[0].discriminator]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(idl.instructions[0].accounts).toEqual([
      { name: "vault", signer: false, writable: true },
      { name: "user", signer: true, writable: true },
      { name: "system_program", signer: false, writable: false },
    ])
    expect(idl.instructions[1].accounts.map(({ name }) => name)).toEqual([
      "vault",
      "authority.owner",
      "authority.recipient",
    ])
    expect([...idl.types.keys()]).toEqual(["Kind", "Config"])
  })

  test("reads an Anchor IDL from before 0.30 and derives each discriminator: sha256('global:' + snake_case(name))[0..8]", () => {
    const idl = parseIdlText(JSON.stringify(LEGACY_IDL)) as AnchorIdl

    expect(idl.format).toBe("anchor_pre_0_30")
    expect(idl.name).toBe("legacy_vault")
    // Drift's `initialize_user` discriminator, as its mainnet IDL account has it.
    expect(bytesToHex(idl.instructions[0].discriminator)).toBe("6f11b9fa3c7a26fe")
    expect(idl.instructions[0].accounts).toEqual([
      { name: "user", signer: false, writable: true },
      { name: "authority", signer: true, writable: false },
    ])
  })

  test("summarizes a Codama IDL by its names only", () => {
    const idl = parseIdlText(JSON.stringify(CODAMA_IDL)) as CodamaIdl

    expect(idl).toMatchObject({
      format: "codama",
      name: "tinyProgram",
      version: "1.2.3",
      instructionNames: ["increment", "reset"],
      accounts: ["counter"],
      errors: [{ code: 1, name: "overflow", msg: "It overflowed." }],
    })
    expect("instructions" in idl).toBe(false)
  })

  test("says why text is not an IDL: not JSON, not an object, neither Anchor nor Codama", () => {
    expect(unreadable("not json")).toContain("does not parse as JSON")
    expect(unreadable("[1, 2]")).toContain("not a JSON object")
    expect(unreadable('{"hello": "world"}')).toContain("neither an Anchor IDL")
  })

  test("skips what is malformed inside an IDL instead of failing: items that are not objects, names that are not text", () => {
    const idl = parseIdlText(
      JSON.stringify({ instructions: [1, { name: 7, args: "x", accounts: [null] }], types: [3] }),
    ) as AnchorIdl

    expect(idl.instructions).toHaveLength(1)
    expect(idl.instructions[0]).toMatchObject({ name: "?", args: [], accounts: [] })
  })

  test("cuts a name longer than 128 characters", () => {
    const idl = parseIdlText(JSON.stringify({ instructions: [{ name: "n".repeat(200) }] })) as AnchorIdl
    expect(idl.instructions[0].name).toBe(`${"n".repeat(128)}…`)
  })
})

describe("snakeCase", () => {
  test.each([
    ["initializeUser", "initialize_user"],
    ["claim", "claim"],
    ["mintTo2", "mint_to2"],
    ["swapV2", "swap_v2"],
    ["HTTPServer", "http_server"],
    ["already_snake", "already_snake"],
  ])("%s is %s", (name, expected) => {
    expect(snakeCase(name)).toBe(expected)
  })
})

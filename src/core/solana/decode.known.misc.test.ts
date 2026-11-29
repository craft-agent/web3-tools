import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { decodeKnown } from "./decode.known"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { createIdempotentAta, setComputeUnitLimit, setComputeUnitPrice } from "./instructions"
import { testAddress } from "./testing"

const A = testAddress(1)

describe("Associated Token Account program", () => {
  test("decodes the CreateIdempotent the package builds, with the roles of its six accounts", () => {
    const { data } = createIdempotentAta(
      testAddress(2),
      testAddress(3),
      A,
      testAddress(4),
      SOLANA_PROGRAMS.tokenProgram,
    )

    expect(decodeKnown(SOLANA_PROGRAMS.associatedTokenProgram, data)).toMatchObject({
      name: "CreateIdempotent",
      args: {},
      roles: ["payer", "associated_token_account", "wallet", "mint", "system_program", "token_program"],
    })
  })

  test("reads no data as Create, the original instruction, and the tags 0 and 2", () => {
    expect(decodeKnown(SOLANA_PROGRAMS.associatedTokenProgram, new Uint8Array())?.name).toBe("Create")
    expect(decodeKnown(SOLANA_PROGRAMS.associatedTokenProgram, Uint8Array.of(0))?.name).toBe("Create")
    expect(decodeKnown(SOLANA_PROGRAMS.associatedTokenProgram, Uint8Array.of(2))).toMatchObject({
      name: "RecoverNested",
      roles: expect.arrayContaining(["nested_mint", "wallet"]),
    })
    expect(decodeKnown(SOLANA_PROGRAMS.associatedTokenProgram, Uint8Array.of(9))).toBeUndefined()
  })
})

describe("Compute Budget program", () => {
  const program = SOLANA_PROGRAMS.computeBudgetProgram

  test("decodes the limit and the price the package builds", () => {
    expect(decodeKnown(program, setComputeUnitLimit(200_000).data)).toMatchObject({
      name: "SetComputeUnitLimit",
      args: { units: 200_000 },
    })
    expect(decodeKnown(program, setComputeUnitPrice(2n ** 63n).data)).toMatchObject({
      name: "SetComputeUnitPrice",
      args: { micro_lamports: "9223372036854775808" },
    })
  })

  test("decodes RequestHeapFrame and SetLoadedAccountsDataSizeLimit", () => {
    expect(decodeKnown(program, borsh(w.u8(1), w.u32(65536)))).toMatchObject({
      name: "RequestHeapFrame",
      args: { bytes: 65536 },
    })
    expect(decodeKnown(program, borsh(w.u8(4), w.u32(1_000_000)))).toMatchObject({
      name: "SetLoadedAccountsDataSizeLimit",
      args: { bytes: 1_000_000 },
    })
  })

  test("says what is wrong with a wrong length, and leaves tag 0 and unknown tags to others", () => {
    expect(decodeKnown(program, Uint8Array.of(2, 1, 2))).toMatchObject({ name: "SetComputeUnitLimit", args: null })
    expect(decodeKnown(program, Uint8Array.of(2, 1, 2))?.error).toContain("the unit limit")
    expect(decodeKnown(program, Uint8Array.of(3, 1))?.error).toContain("the price")
    expect(decodeKnown(program, Uint8Array.of(0, 1, 2, 3, 4))).toBeUndefined()
    expect(decodeKnown(program, new Uint8Array())).toBeUndefined()
  })
})

describe("Memo programs", () => {
  const programs = [SOLANA_PROGRAMS.memoV1Program, SOLANA_PROGRAMS.memoProgram, SOLANA_PROGRAMS.memoV4Program]

  test.each(programs)("%s reads its data as UTF-8 text, and its accounts as signers", (program) => {
    expect(decodeKnown(program, new TextEncoder().encode("gm ☀️"))).toMatchObject({
      name: "Memo",
      args: { text: "gm ☀️" },
      rest: "signer",
      truncated: [],
    })
  })

  test("shows data that is not UTF-8 as hex and says so", () => {
    expect(decodeKnown(SOLANA_PROGRAMS.memoProgram, Uint8Array.of(0xff, 0xfe, 0x41))?.args).toEqual({
      text: "0xfffe41",
      invalid_utf8: true,
    })
  })

  test("cuts text and hex at 1024 bytes and says how long they were", () => {
    const text = decodeKnown(SOLANA_PROGRAMS.memoProgram, new TextEncoder().encode("a".repeat(1500)))
    expect((text?.args?.text as string).length).toBe(1024)
    expect(text?.truncated).toEqual([{ path: "text", truncated_from: 1500 }])

    const hex = decodeKnown(SOLANA_PROGRAMS.memoProgram, new Uint8Array(1500).fill(0xff))
    expect((hex?.args?.text as string).length).toBe(2 + 2048)
    expect(hex?.args?.invalid_utf8).toBe(true)
    expect(hex?.truncated).toEqual([{ path: "text", truncated_from: 1500 }])
  })

  test("reads an empty memo as empty text", () => {
    expect(decodeKnown(SOLANA_PROGRAMS.memoProgram, new Uint8Array())?.args).toEqual({ text: "" })
  })
})

describe("Address Lookup Table, Stake and Vote programs", () => {
  test("names a lookup table instruction by its u32 tag and says its arguments are not decoded", () => {
    const decoded = decodeKnown(SOLANA_PROGRAMS.addressLookupTableProgram, borsh(w.u32(2), new Uint8Array(40)))

    expect(decoded).toMatchObject({
      name: "ExtendLookupTable",
      args: {},
      roles: ["lookup_table", "authority", "payer", "system_program"],
    })
    expect(decoded?.note).toContain("not decoded")
    expect(decodeKnown(SOLANA_PROGRAMS.addressLookupTableProgram, w.u32(4))?.name).toBe("CloseLookupTable")
    expect(decodeKnown(SOLANA_PROGRAMS.addressLookupTableProgram, w.u32(9))).toBeUndefined()
  })

  test("names a stake instruction by its tag, and warns on the ones that change an authority", () => {
    const { stakeProgram } = SOLANA_PROGRAMS

    expect(decodeKnown(stakeProgram, w.u32(2))?.name).toBe("DelegateStake")
    expect(decodeKnown(stakeProgram, w.u32(17))?.name).toBe("MoveLamports")
    for (const tag of [1, 8, 10, 11])
      expect(decodeKnown(stakeProgram, w.u32(tag))?.warning).toContain("Hands over control")
    expect(decodeKnown(stakeProgram, w.u32(4))?.warning).toBeUndefined()
    expect(decodeKnown(stakeProgram, w.u32(18))).toBeUndefined()
  })

  test("leaves the Vote and Token Metadata programs undecoded", () => {
    expect(decodeKnown(SOLANA_PROGRAMS.voteProgram, w.u32(2))).toBeUndefined()
    expect(decodeKnown(SOLANA_PROGRAMS.tokenMetadataProgram, Uint8Array.of(0))).toBeUndefined()
  })
})

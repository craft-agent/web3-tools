import { describe, expect, test } from "bun:test"
import { equalBytes } from "@noble/curves/utils.js"
import { base58, base64 } from "@scure/base"
import { deflateSync } from "node:zlib"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { anchorLegacyContent, idlAddresses, programMetadataContent } from "./idl.account"
import { DRIFT_IDL_ACCOUNT, DRIFT_IDL_ACCOUNT_BASE64, DRIFT_PROGRAM } from "./idl.fixtures.mainnet"
import { MAX_IDL_BYTES } from "./idl.inflate"
import { IdlUnreadable } from "./idl.types"
import { FakeSolanaCluster } from "./testing.cluster"
import { addAnchorIdl, programMetadataData, type ProgramMetadataInit } from "./testing.cluster.idl"
import { testAddress } from "./testing"
import type { SolanaAccount } from "./reads"

const PROGRAM = testAddress(50)
const AUTHORITY = testAddress(51)
const CONTENT = '{"instructions":[]}'

/** An account of `data` owned by `owner`, as `readAccounts` returns it. */
function accountOf(data: Uint8Array, owner: string): SolanaAccount {
  return { lamports: 1n, owner, executable: false, space: data.length, data }
}

function metadata(init: ProgramMetadataInit = {}, owner: string = SOLANA_PROGRAMS.programMetadataProgram) {
  return accountOf(programMetadataData(PROGRAM, { content: CONTENT, ...init }), owner)
}

function unreadable(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    expect(error).toBeInstanceOf(IdlUnreadable)
    return (error as Error).message
  }
  throw new Error("the call did not fail")
}

describe("idlAddresses", () => {
  test("derive the accounts mainnet holds for Drift: the canonical Program Metadata idl and the legacy Anchor IDL", () => {
    // Both were read with getAccountInfo on mainnet-beta: the first owned by ProgM6JC…, the second by Drift itself.
    expect(idlAddresses(DRIFT_PROGRAM)).toEqual({
      programMetadata: DRIFT_IDL_ACCOUNT,
      anchorLegacy: "8BKPjRu7Hvd6Y2J67EdLx9MsrZFQwEMVwYg7NeVbAPF8",
    })
  })

  test("derive Jupiter's legacy Anchor IDL account, which mainnet holds", () => {
    expect(idlAddresses("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4").anchorLegacy).toBe(
      "C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa",
    )
  })
})

describe("programMetadataContent", () => {
  test("opens the account mainnet holds for Drift: direct, UTF-8, zlib, JSON, no authority", () => {
    const account = accountOf(base64.decode(DRIFT_IDL_ACCOUNT_BASE64), SOLANA_PROGRAMS.programMetadataProgram)

    const { text, authority } = programMetadataContent(DRIFT_PROGRAM, account)

    expect(authority).toBeNull()
    expect(JSON.parse(text).address).toBe(DRIFT_PROGRAM)
  })

  test("reads the authority of a metadata account when it has one", () => {
    expect(programMetadataContent(PROGRAM, metadata({ authority: AUTHORITY })).authority).toBe(AUTHORITY)
  })

  test.each(["none", "gzip", "zlib"] as const)("opens JSON stored with %s compression", (compression) => {
    expect(programMetadataContent(PROGRAM, metadata({ compression })).text).toBe(CONTENT)
  })

  test("tries a format that is not stated (none) as JSON, as mainnet holds IDLs so", () => {
    expect(programMetadataContent(PROGRAM, metadata({ format: "none" })).text).toBe(CONTENT)
  })

  test("reads base58 and base64 encodings as the Program Metadata client does: the text of the stored bytes", () => {
    const bytes = new TextEncoder().encode("hi")
    expect(
      programMetadataContent(PROGRAM, metadata({ stored: bytes, compression: "none", encoding: "base58" })).text,
    ).toBe(base58.encode(bytes))
    expect(
      programMetadataContent(PROGRAM, metadata({ stored: bytes, compression: "none", encoding: "base64" })).text,
    ).toBe(base64.encode(bytes))
    expect(
      programMetadataContent(PROGRAM, metadata({ stored: bytes, compression: "none", encoding: "none" })).text,
    ).toBe("6869")
  })

  test("does not fetch a URL: the IDL lives off-chain", () => {
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ source: "url" })))).toContain("off-chain")
  })

  test("does not follow an external account", () => {
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ source: "external" })))).toContain(
      "another account",
    )
  })

  test.each(["yaml", "toml"] as const)("names %s as a format it does not read", (format) => {
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ format })))).toContain(`stored as ${format}`)
  })

  test("refuses an account of another owner, another program, a non-canonical one and an unfinished upload", () => {
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({}, testAddress(60))))).toContain("not owned")
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ headerProgram: testAddress(61) })))).toContain(
      "another program",
    )
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ canonical: false })))).toContain("not canonical")
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ discriminator: 1 })))).toContain("unfinished")
  })

  test("refuses a data length longer than the account, an unknown header byte and bytes that do not inflate", () => {
    const data = programMetadataData(PROGRAM, { content: CONTENT })
    new DataView(data.buffer).setUint32(87, data.length, true)
    expect(
      unreadable(() => programMetadataContent(PROGRAM, accountOf(data, SOLANA_PROGRAMS.programMetadataProgram))),
    ).toContain("less data")
    const odd = programMetadataData(PROGRAM, { content: CONTENT })
    odd[84] = 9
    expect(
      unreadable(() => programMetadataContent(PROGRAM, accountOf(odd, SOLANA_PROGRAMS.programMetadataProgram))),
    ).toContain("compression byte")
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ stored: Uint8Array.of(1, 2, 3) })))).toContain(
      "does not inflate",
    )
  })

  test("stops inflating at 2 MiB and says so, and refuses stored data over it without compression", () => {
    const bomb = deflateSync(new Uint8Array(MAX_IDL_BYTES + 1))
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ stored: bomb })))).toContain("2 MiB")
    const big = new Uint8Array(MAX_IDL_BYTES + 1).fill(32)
    expect(unreadable(() => programMetadataContent(PROGRAM, metadata({ stored: big, compression: "none" })))).toContain(
      "2 MiB",
    )
  })

  test("accepts the largest IDL that fits 2 MiB", () => {
    const text = `${" ".repeat(MAX_IDL_BYTES - 2)}{}`
    expect(programMetadataContent(PROGRAM, metadata({ content: text })).text).toHaveLength(MAX_IDL_BYTES)
  })

  test("refuses text that is not UTF-8", () => {
    const bytes = Uint8Array.of(0xff, 0xfe)
    expect(
      unreadable(() => programMetadataContent(PROGRAM, metadata({ stored: bytes, compression: "none" }))),
    ).toContain("UTF-8")
  })
})

describe("anchorLegacyContent", () => {
  function legacy(init: Partial<Parameters<typeof addAnchorIdl>[2]> = {}) {
    const cluster = new FakeSolanaCluster()
    const address = addAnchorIdl(cluster, PROGRAM, { content: CONTENT, authority: AUTHORITY, ...init })
    const entry = cluster.entryAt(address)
    if (entry?.kind !== "plain") throw new Error("no account")
    return accountOf(entry.data, entry.owner)
  }

  test("starts with the discriminator mainnet's IDL accounts begin with: sha256(internal:IdlAccount)[0..8]", () => {
    expect(
      equalBytes(legacy().data!.subarray(0, 8), Uint8Array.of(0x18, 0x46, 0x62, 0xbf, 0x3a, 0x90, 0x7b, 0x9e)),
    ).toBe(true)
  })

  test("opens the zlib-compressed JSON and gives the authority", () => {
    expect(anchorLegacyContent(PROGRAM, legacy())).toEqual({ text: CONTENT, authority: AUTHORITY })
  })

  test("reads an erased (all-zero) authority as none", () => {
    expect(anchorLegacyContent(PROGRAM, legacy({ authority: null })).authority).toBeNull()
  })

  test("refuses an account the program does not own, one that is not an IDL account and one cut short", () => {
    expect(unreadable(() => anchorLegacyContent(PROGRAM, legacy({ owner: testAddress(62) })))).toContain("not owned")
    expect(unreadable(() => anchorLegacyContent(PROGRAM, accountOf(new Uint8Array(60), PROGRAM)))).toContain(
      "not an Anchor IDL",
    )
    const account = legacy()
    const cut = { ...account, data: account.data!.subarray(0, 46) }
    expect(unreadable(() => anchorLegacyContent(PROGRAM, cut))).toContain("less data")
  })

  test("stops a zlib bomb at 2 MiB", () => {
    const bomb = deflateSync(new Uint8Array(MAX_IDL_BYTES + 1))
    expect(unreadable(() => anchorLegacyContent(PROGRAM, legacy({ stored: bomb })))).toContain("2 MiB")
  })
})

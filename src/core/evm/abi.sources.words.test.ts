import { describe, expect, test } from "bun:test"
import type { UnverifiedLookup, VerifiedLookup } from "./abi.sources.types"
import { firstUnasked, unaskedWords } from "./abi.sources.words"

const ASKED_ALL: UnverifiedLookup = { status: "unverified", checked: ["sourcify", "etherscan"], unchecked: [] }
const UNASKED: UnverifiedLookup = {
  status: "unverified",
  checked: ["sourcify"],
  unchecked: [{ source: "etherscan", reason: "no ETHERSCAN_API_KEY" }],
}
const FAILED: VerifiedLookup = {
  status: "not_read",
  failures: [{ source: "sourcify", reason: "upstream_error: down" }],
}

describe("unaskedWords", () => {
  test("a lookup that asked every source adds nothing to 'not verified'", () => {
    expect(unaskedWords(ASKED_ALL)).toBe("")
  })

  test("a source that was not asked is named with why, after where the lookup did look", () => {
    expect(unaskedWords(UNASKED)).toBe(" on Sourcify, and Etherscan was not asked (no ETHERSCAN_API_KEY)")
  })

  test("a lookup that asked no source names only what was not asked", () => {
    const none: UnverifiedLookup = {
      status: "unverified",
      checked: [],
      unchecked: [
        { source: "sourcify", reason: "off" },
        { source: "etherscan", reason: "no key" },
      ],
    }
    expect(unaskedWords(none)).toBe(", and Sourcify was not asked (off) and Etherscan was not asked (no key)")
  })
})

describe("firstUnasked", () => {
  test("the first lookup no source verified while one was not asked", () => {
    expect(firstUnasked([null, ASKED_ALL, UNASKED])).toBe(UNASKED)
  })

  test("none when every source was asked, a lookup failed, or there is no lookup", () => {
    expect(firstUnasked([ASKED_ALL, FAILED, null])).toBeUndefined()
    expect(firstUnasked([])).toBeUndefined()
  })
})

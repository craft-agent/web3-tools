import { describe, expect, test } from "bun:test"
import { word } from "./abi"
import { decodeCall, encodeCall } from "./abi.codec"
import { parseSignature } from "./abi.signature"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

const transfer = parseSignature("function transfer(address to, uint256 value)")
const transferCall = encodeCall(transfer, [ALICE, "7"])
const hexOf = (text: string) => Buffer.from(text).toString("hex")

/** An ERC-8021 attribution suffix: the codes, their length, the schema id and the 16-byte marker. */
const erc8021 = (codes: string) =>
  `${hexOf(codes)}${codes.length.toString(16).padStart(2, "0")}00${"80218021".repeat(4)}`

describe("decodeCall with bytes after the arguments", () => {
  test("a call that fits exactly has no trailing", () => {
    expect(decodeCall(transfer, transferCall)).toEqual({
      inputs: [
        { name: "to", type: "address", value: ALICE },
        { name: "value", type: "uint256", value: "7" },
      ],
    })
  })

  test("an ERC-2771 sender after transfer's arguments comes back as trailing", () => {
    const decoded = decodeCall(transfer, `${transferCall}${BOB.slice(2).toLowerCase()}`)
    expect(decoded?.inputs.map(({ value }) => value)).toEqual([ALICE, "7"])
    expect(decoded?.trailing).toEqual({ length: 20, data: BOB.toLowerCase() })
  })

  test("a call without arguments takes any suffix as trailing", () => {
    const decoded = decodeCall(parseSignature("totalSupply()"), `0x18160ddd${"ab".repeat(20)}`)
    expect(decoded).toEqual({ inputs: [], trailing: { length: 20, data: `0x${"ab".repeat(20)}` } })
  })

  test("an ERC-8021-shaped suffix, whole", () => {
    const suffix = erc8021("base,app")
    const decoded = decodeCall(transfer, `${transferCall}${suffix}`)
    expect(decoded?.inputs[1]?.value).toBe("7")
    expect(decoded?.trailing).toEqual({ length: suffix.length / 2, data: `0x${suffix}` })
    expect(decoded?.trailing?.data.endsWith("80218021".repeat(4))).toBe(true)
  })

  test("a suffix on a function with dynamic arguments", () => {
    const item = parseSignature("f(string memo, uint256[] ids, (address who, bytes data) pair)")
    const call = encodeCall(item, ["hello", ["1", "2"], [BOB, "0xdead"]])
    const suffix = `${BOB.slice(2).toLowerCase()}`
    const decoded = decodeCall(item, `${call}${suffix}`)
    expect(decoded?.inputs.map(({ name, value }) => [name, value])).toEqual([
      ["memo", "hello"],
      ["ids", ["1", "2"]],
      ["pair", { who: BOB, data: "0xdead" }],
    ])
    expect(decoded?.trailing).toEqual({ length: 20, data: `0x${suffix}` })
    expect(decodeCall(item, call)?.trailing).toBeUndefined()
  })

  test("a suffix of a single byte, and one longer than 1024 bytes is cut with its length", () => {
    expect(decodeCall(transfer, `${transferCall}00`)?.trailing).toEqual({ length: 1, data: "0x00" })
    const long = decodeCall(transfer, `${transferCall}${"cd".repeat(3000)}`)
    expect(long?.trailing).toEqual({ length: 3000, data: `0x${"cd".repeat(1024)}`, truncated_from: 3000 })
  })

  test("a body that is malformed stays undecodable, with a suffix or without", () => {
    const suffix = BOB.slice(2).toLowerCase()
    const dirty = `0xa9059cbb${word(2n ** 200n)}${word(7n)}`
    expect(decodeCall(transfer, dirty)).toBeUndefined()
    expect(decodeCall(transfer, `${dirty}${suffix}`)).toBeUndefined()
    expect(decodeCall(transfer, transferCall.slice(0, -2))).toBeUndefined()
    expect(decodeCall(transfer, `${transferCall.slice(0, -2)}`)).toBeUndefined()
    const text = parseSignature("f(string)")
    const bad = `${encodeCall(text, ["a"]).slice(0, 10)}${word(2n ** 40n)}${word(1n)}${"61".padEnd(64, "0")}`
    expect(decodeCall(text, `${bad}${suffix}`)).toBeUndefined()
    expect(decodeCall(parseSignature("f(bool)"), `0xc6e0d6a1${word(2n)}${suffix}`)).toBeUndefined()
  })

  test("an encoding that is not the canonical one is undecodable, since its length cannot be told from a suffix", () => {
    const text = parseSignature("f(string)")
    const gap = `${encodeCall(text, ["a"]).slice(0, 10)}${word(64n)}${word(0n)}${word(1n)}${"61".padEnd(64, "0")}`
    expect(decodeCall(text, `${gap}${BOB.slice(2)}`)).toBeUndefined()
  })

  test("another selector is still undecodable", () => {
    expect(decodeCall(transfer, `0x12345678${"00".repeat(64)}${BOB.slice(2)}`)).toBeUndefined()
  })
})

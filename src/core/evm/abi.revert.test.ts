import { describe, expect, test } from "bun:test"
import { word } from "./abi"
import { encodeCall } from "./abi.codec"
import { decodeRevert, PANIC_MEANINGS } from "./abi.revert"
import { parseSignature } from "./abi.signature"

const ERROR_SELECTOR = "0x08c379a0"
const PANIC_SELECTOR = "0x4e487b71"
const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"

const reason = (text: string) => encodeCall(parseSignature("Error(string)"), [text])
const panic = (code: bigint) => `${PANIC_SELECTOR}${word(code)}`

describe("decodeRevert", () => {
  test("no data is a revert without a reason", () => {
    expect(decodeRevert("0x")).toEqual({ kind: "empty" })
  })

  test("Error(string) gives its reason", () => {
    expect(decodeRevert(reason("ERC20: transfer amount exceeds balance"))).toEqual({
      kind: "error",
      message: "ERC20: transfer amount exceeds balance",
    })
  })

  test("Panic(uint256) gives its code and Solidity's meaning, for every code the table has", () => {
    for (const [code, meaning] of PANIC_MEANINGS) {
      expect(decodeRevert(panic(code))).toEqual({ kind: "panic", code: `0x${code.toString(16)}`, meaning })
    }
    expect(PANIC_MEANINGS.size).toBe(10)
    expect(decodeRevert(panic(0x11n))).toMatchObject({ meaning: expect.stringContaining("overflow") })
    expect(decodeRevert(panic(0x99n))).toEqual({ kind: "panic", code: "0x99", meaning: null })
  })

  test("a custom error of the ABI gives its name, signature and arguments", () => {
    const abi = [parseSignature("error InsufficientBalance(uint256 available, address who)")]
    const data = encodeCall(abi[0]!, ["5", ALICE])
    expect(decodeRevert(data, abi)).toEqual({
      kind: "custom",
      name: "InsufficientBalance",
      signature: "InsufficientBalance(uint256,address)",
      selector: data.slice(0, 10),
      args: [
        { name: "available", type: "uint256", value: "5" },
        { name: "who", type: "address", value: ALICE },
      ],
    })
  })

  test("an error the ABI does not have is unknown, with its selector and data", () => {
    const data = encodeCall(parseSignature("Other(uint8)"), [1])
    expect(decodeRevert(data, [parseSignature("error Unauthorized(address)")])).toEqual({
      kind: "unknown",
      selector: data.slice(0, 10),
      data,
    })
    expect(decodeRevert("0x1234")).toEqual({ kind: "unknown", selector: null, data: "0x1234" })
  })

  test("a function in the ABI is not taken for an error", () => {
    const data = encodeCall(parseSignature("transfer(address,uint256)"), [ALICE, 1])
    expect(decodeRevert(data, [parseSignature("transfer(address,uint256)")])).toMatchObject({ kind: "unknown" })
  })

  test("data that does not decode as what its selector says is undecodable", () => {
    expect(decodeRevert(`${ERROR_SELECTOR}1234`)).toBeUndefined()
    expect(decodeRevert(`${ERROR_SELECTOR}${word(32n)}${word(2n ** 255n)}`)).toBeUndefined()
    expect(decodeRevert(PANIC_SELECTOR)).toBeUndefined()
    expect(decodeRevert(`${PANIC_SELECTOR}${word(1n)}00`)).toBeUndefined()
    const abi = [parseSignature("error Unauthorized(address)")]
    expect(decodeRevert(`${encodeCall(abi[0]!, [ALICE])}00`, abi)).toBeUndefined()
    expect(decodeRevert("not hex")).toBeUndefined()
  })

  test("a reason that is not UTF-8 is its bytes as hex, marked invalid_utf8", () => {
    const data = `${ERROR_SELECTOR}${encodeCall(parseSignature("f(bytes)"), ["0xc328ff"]).slice(10)}`
    expect(decodeRevert(data)).toEqual({ kind: "error", message: "0xc328ff", invalid_utf8: true })
  })

  test("cuts a long reason and long unknown data, saying how long they were", () => {
    expect(decodeRevert(reason("r".repeat(3000)))).toEqual({
      kind: "error",
      message: "r".repeat(1024),
      truncated_from: 3000,
    })
    const long = `0xdeadbeef${"ab".repeat(2000)}`
    expect(decodeRevert(long)).toEqual({
      kind: "unknown",
      selector: "0xdeadbeef",
      data: `0xdeadbeef${"ab".repeat(1020)}`,
      truncated_from: 2004,
    })
  })
})

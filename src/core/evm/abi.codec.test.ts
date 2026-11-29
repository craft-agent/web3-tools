import { describe, expect, test } from "bun:test"
import { decodeCall, encodeCall } from "./abi.codec"
import { parseSignature } from "./abi.signature"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const MAX_UINT256 = (2n ** 256n - 1n).toString()

function refusal(signature: string, args: unknown[]): string {
  try {
    encodeCall(parseSignature(signature), args)
  } catch (error) {
    expect(error).toMatchObject({ code: "invalid_argument" })
    return (error as Error).message
  }
  throw new Error("the arguments were accepted")
}

describe("encodeCall", () => {
  test("encodes a transfer: the selector, the address word and the amount word", () => {
    expect(encodeCall(parseSignature("transfer(address,uint256)"), [ALICE, "1000"])).toBe(
      `0xa9059cbb000000000000000000000000${ALICE.slice(2).toLowerCase()}${1000n.toString(16).padStart(64, "0")}`,
    )
  })

  test("takes integers as decimal strings, 0x hex or safe numbers", () => {
    const item = parseSignature("f(uint256,uint8,int16)")
    const expected = encodeCall(item, ["255", "1", "-5"])
    expect(encodeCall(item, ["0xff", 1, -5])).toBe(expected)
    expect(encodeCall(item, [255, "0x1", "-5"])).toBe(expected)
    expect(decodeCall(item, encodeCall(item, [MAX_UINT256, 255, "-32768"]))?.inputs.map(({ value }) => value)).toEqual([
      MAX_UINT256,
      "255",
      "-32768",
    ])
  })

  test("round-trips tuples given as lists or as objects, arrays and dynamic types", () => {
    const item = parseSignature(
      "function f((uint256 amount, address to)[] payments, bytes32 salt, string memo, bytes data, bool[2] flags, uint8[] small)",
    )
    const salt = `0x${"ab".repeat(32)}`
    const asObjects = encodeCall(item, [
      [
        { amount: "1", to: ALICE },
        { to: BOB, amount: 2 },
      ],
      salt,
      "héllo",
      "0x0102",
      [true, false],
      [],
    ])
    const asLists = encodeCall(item, [
      [
        ["1", ALICE],
        ["0x2", BOB.toLowerCase()],
      ],
      salt,
      "héllo",
      "0x0102",
      [true, false],
      [],
    ])
    expect(asLists).toBe(asObjects)
    expect(decodeCall(item, asObjects)?.inputs.map(({ name, type, value }) => ({ name, type, value }))).toEqual([
      {
        name: "payments",
        type: "(uint256,address)[]",
        value: [
          { amount: "1", to: ALICE },
          { amount: "2", to: BOB },
        ],
      },
      { name: "salt", type: "bytes32", value: salt },
      { name: "memo", type: "string", value: "héllo" },
      { name: "data", type: "bytes", value: "0x0102" },
      { name: "flags", type: "bool[2]", value: [true, false] },
      { name: "small", type: "uint8[]", value: [] },
    ])
  })

  test("encodes a call without arguments as its selector", () => {
    expect(encodeCall(parseSignature("totalSupply()"), [])).toBe("0x18160ddd")
  })

  test("refuses an event, which is not called", () => {
    expect(() => encodeCall(parseSignature("event Transfer(address indexed from)"), [ALICE])).toThrow("is an event")
  })
})

describe("a bad argument", () => {
  test("is refused with its path and the type it needs", () => {
    expect(refusal("transfer(address,uint256)", ["0x1234", "1"])).toContain("args[0] must be an EVM address")
    expect(refusal("transfer(address,uint256)", [ALICE, "-1"])).toContain("args[1] must be a uint256")
    expect(refusal("transfer(address,uint256)", [ALICE, 1.5])).toContain("safe integer")
    expect(refusal("transfer(address,uint256)", [ALICE, true])).toContain("args[1] must be a uint256")
    expect(refusal("f(address[])", [[ALICE, BOB.toUpperCase().replace("0X", "0x").slice(0, 20)]])).toContain(
      "args[0][1] must be an EVM address",
    )
  })

  test("names a path inside a tuple, an array and a named component", () => {
    const signature = "f((address to, uint256 amount)[] payments, bytes4 id)"
    expect(
      refusal(signature, [
        [
          { to: ALICE, amount: "1" },
          { to: ALICE, amount: "x" },
        ],
        "0x01020304",
      ]),
    ).toContain("args[0][1].amount must be a uint256")
    expect(refusal(signature, [[{ to: ALICE }], "0x01020304"])).toContain("args[0][0].amount must be given")
    expect(refusal(signature, [[{ to: ALICE, amount: 1, extra: 2 }], "0x01020304"])).toContain("args[0][0].extra")
    expect(refusal(signature, [[["only one"]], "0x01020304"])).toContain("args[0][0] must be a tuple of 2")
    expect(refusal(signature, ["nope", "0x01020304"])).toContain("args[0] must be a list (")
  })

  test("is checked for range: uintN, intN, bytesN", () => {
    expect(refusal("f(uint8)", [256])).toContain("0 to 2^8-1")
    expect(refusal("f(int8)", [128])).toContain("-2^7 to 2^7-1")
    expect(refusal("f(uint256)", [`${MAX_UINT256}0`])).toContain("args[0] must be a uint256")
    expect(refusal("f(uint256)", ["1".repeat(100)])).toContain("args[0] must be a uint256")
    expect(refusal("f(bytes4)", ["0x010203"])).toContain("a bytes4 (0x and 8 hex digits)")
    expect(refusal("f(bytes)", ["0x123"])).toContain("args[0] must be bytes")
    expect(refusal("f(bool)", ["true"])).toContain("a bool")
    expect(refusal("f(string)", [1])).toContain("a string")
    expect(refusal("f(uint8[2])", [[1]])).toContain("a list of 2")
  })

  test("is refused when the count is wrong, or the arguments are no list", () => {
    expect(refusal("transfer(address,uint256)", [ALICE])).toBe("Expected 2 arguments (address,uint256), got 1.")
    expect(refusal("totalSupply()", [1])).toBe("Expected 0 arguments (), got 1.")
    expect(refusal("f(uint8)", "1" as unknown as unknown[])).toContain("args must be a list of 1")
  })

  test("never echoes more than a short part of a long value", () => {
    expect(refusal("f(uint8)", ["z".repeat(500)]).length).toBeLessThan(250)
  })
})

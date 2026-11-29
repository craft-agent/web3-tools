import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { word } from "./abi"
import { decodeCall, decodeLog, decodeResult, encodeCall, MAX_DECODE_BYTES, MAX_VALUE_BYTES } from "./abi.codec"
import { itemTopic, parseSignature } from "./abi.signature"
import type { AbiItem } from "./abi.types"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

const addressWord = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`

/** The body of a call (the arguments after the selector) as `0x` hex, which is also how a result is encoded. */
function bodyOf(signature: string, args: unknown[]): string {
  return `0x${encodeCall(parseSignature(signature), args).slice(10)}`
}

describe("decodeResult", () => {
  test("decodes outputs with names, and a single unnamed output", () => {
    const item = parseSignature("function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 last)")
    const data = bodyOf("f(uint112,uint112,uint32)", ["5", "6", 7])
    expect(decodeResult(item, data)).toEqual([
      { name: "reserve0", type: "uint112", value: "5" },
      { name: "reserve1", type: "uint112", value: "6" },
      { name: "last", type: "uint32", value: "7" },
    ])
    expect(decodeResult(parseSignature("balanceOf(address)(uint256)"), `0x${word(9n)}`)).toEqual([
      { name: null, type: "uint256", value: "9" },
    ])
  })

  test("returns addresses checksummed, bytes as hex and tuples as objects, or as lists when unnamed", () => {
    const named = parseSignature("f() returns ((address owner, bytes4 id, int8 delta) info)")
    const data = bodyOf("f((address,bytes4,int8))", [[ALICE, "0xdeadbeef", -3]])
    expect(decodeResult(named, data)?.[0]?.value).toEqual({ owner: ALICE, id: "0xdeadbeef", delta: "-3" })
    expect(decodeResult(parseSignature("f() returns ((address,bytes4,int8))"), data)?.[0]?.value).toEqual([
      ALICE,
      "0xdeadbeef",
      "-3",
    ])
  })

  test("a tuple whose component names repeat is a list", () => {
    const item: AbiItem = {
      type: "function",
      name: "f",
      inputs: [],
      outputs: [
        {
          type: "tuple",
          components: [
            { name: "a", type: "uint8" },
            { name: "a", type: "uint8" },
          ],
        },
      ],
    }
    expect(decodeResult(item, bodyOf("f((uint8,uint8))", [[1, 2]]))?.[0]?.value).toEqual(["1", "2"])
  })
})

describe("decodeLog", () => {
  const item = parseSignature("event Named(string indexed tag, address indexed who, uint256 value, bytes memo)")
  const tagTopic = `0x${bytesToHex(keccak_256(new TextEncoder().encode("hi")))}`

  test("brings an indexed dynamic value back as its hash, marked hashed", () => {
    const data = bodyOf("f(uint256,bytes)", ["42", "0xaa"])
    expect(decodeLog(item, [itemTopic(item), tagTopic, addressWord(ALICE)], data)).toEqual([
      { name: "tag", type: "string", value: tagTopic, hashed: true },
      { name: "who", type: "address", value: ALICE },
      { name: "value", type: "uint256", value: "42" },
      { name: "memo", type: "bytes", value: "0xaa" },
    ])
  })

  test("is undecodable for another first topic, a wrong topic count, a topic that is no word or bad data", () => {
    const data = bodyOf("f(uint256,bytes)", ["42", "0xaa"])
    expect(decodeLog(item, [`0x${"11".repeat(32)}`, tagTopic, addressWord(ALICE)], data)).toBeUndefined()
    expect(decodeLog(item, [itemTopic(item), tagTopic], data)).toBeUndefined()
    expect(decodeLog(item, [itemTopic(item), tagTopic, "0x1234"], data)).toBeUndefined()
    expect(decodeLog(item, [itemTopic(item), tagTopic, addressWord(ALICE)], "0x01")).toBeUndefined()
    expect(decodeLog(parseSignature("f(uint8)"), [itemTopic(item)], "0x")).toBeUndefined()
  })

  test("an address topic with bits above 160 is undecodable", () => {
    const data = bodyOf("f(uint256,bytes)", ["42", "0xaa"])
    expect(decodeLog(item, [itemTopic(item), tagTopic, `0x${"ff".repeat(32)}`], data)).toBeUndefined()
  })

  test("an event without fields in data takes empty data only", () => {
    const approval = parseSignature(
      "event Approval(address indexed owner, address indexed spender, uint256 indexed id)",
    )
    const topics = [itemTopic(approval), addressWord(ALICE), addressWord(BOB), `0x${word(5n)}`]
    expect(decodeLog(approval, topics, "0x")?.map(({ value }) => value)).toEqual([ALICE, BOB, "5"])
    expect(decodeLog(approval, topics, `0x${word(1n)}`)).toBeUndefined()
  })
})

describe("long values", () => {
  test("a string over 1024 bytes is cut at a character, with its length", () => {
    const text = "é".repeat(1000)
    const [value] = decodeResult(parseSignature("f() returns (string)"), bodyOf("f(string)", [text])) ?? []
    expect(value?.value).toBe("é".repeat(512))
    expect(value?.truncated_from).toBe(2000)
    const odd = decodeResult(parseSignature("f() returns (string)"), bodyOf("f(string)", [`a${text}`]))?.[0]
    expect(odd?.value).toBe(`a${"é".repeat(511)}`)
    expect(odd?.truncated_from).toBe(2001)
  })

  test("bytes over 1024 bytes are cut, and a value of exactly 1024 is not", () => {
    const [long] =
      decodeResult(parseSignature("f() returns (bytes)"), bodyOf("f(bytes)", [`0x${"ab".repeat(3000)}`])) ?? []
    expect(long?.value).toBe(`0x${"ab".repeat(MAX_VALUE_BYTES)}`)
    expect(long?.truncated_from).toBe(3000)
    const [exact] =
      decodeResult(parseSignature("f() returns (bytes)"), bodyOf("f(bytes)", [`0x${"ab".repeat(1024)}`])) ?? []
    expect(exact?.truncated_from).toBeUndefined()
  })

  test("a long value nested in a tuple is listed by its path", () => {
    const item = parseSignature("f() returns ((uint8 id, string memo)[] notes)")
    const data = bodyOf("f((uint8,string)[])", [
      [
        [1, "ok"],
        [2, "x".repeat(2000)],
      ],
    ])
    const [notes] = decodeResult(item, data) ?? []
    expect(notes?.truncated_from).toBeUndefined()
    expect(notes?.truncated).toEqual([{ path: "[1].memo", truncated_from: 2000 }])
    expect((notes?.value as { memo: string }[])[1]?.memo).toHaveLength(1024)
  })
})

describe("a string that is not UTF-8", () => {
  test("at the top level is its bytes as hex, marked invalid_utf8", () => {
    const [value] = decodeResult(parseSignature("f() returns (string memo)"), bodyOf("f(bytes)", ["0xff61c3"])) ?? []
    expect(value).toEqual({ name: "memo", type: "string", value: "0xff61c3", invalid_utf8: true })
  })

  test("a valid string beside it is read as text", () => {
    const item = parseSignature("f() returns (string good, string bad)")
    const result = decodeResult(item, bodyOf("f(bytes,bytes)", ["0x68690a", "0xc328"]))
    expect(result?.map(({ value, invalid_utf8 }) => [value, invalid_utf8])).toEqual([
      ["hi\n", undefined],
      ["0xc328", true],
    ])
  })

  test("nested in a tuple or an array is listed by its path, and the rest is read", () => {
    const item = parseSignature("f() returns ((uint8 id, string memo)[] notes, string[] tags)")
    const data = bodyOf("f((uint8,bytes)[],bytes[])", [
      [
        [1, "0x6f6b"],
        [2, "0xfffe"],
      ],
      ["0x6162", "0x80"],
    ])
    const [notes, tags] = decodeResult(item, data) ?? []
    expect(notes?.value).toEqual([
      { id: "1", memo: "ok" },
      { id: "2", memo: "0xfffe" },
    ])
    expect(notes?.invalid_utf8).toEqual([{ path: "[1].memo" }])
    expect(tags?.value).toEqual(["ab", "0x80"])
    expect(tags?.invalid_utf8).toEqual([{ path: "[1]" }])
  })

  test("is cut like bytes when it is long, and keeps both marks", () => {
    const [value] =
      decodeResult(parseSignature("f() returns (string)"), bodyOf("f(bytes)", [`0x${"ff".repeat(2000)}`])) ?? []
    expect(value?.invalid_utf8).toBe(true)
    expect(value?.value).toBe(`0x${"ff".repeat(1024)}`)
    expect(value?.truncated_from).toBe(2000)
  })

  test("encodes a string argument as before", () => {
    const item = parseSignature("f(string)")
    expect(decodeCall(item, encodeCall(item, ["héllo"]))?.inputs[0]).toEqual({
      name: null,
      type: "string",
      value: "héllo",
    })
  })
})

describe("untrusted data", () => {
  const uint = parseSignature("f(uint256)")
  const string = parseSignature("f() returns (string)")

  test("is undecodable, not an error, when it is short, padded wrongly or of another selector", () => {
    expect(decodeCall(uint, "0xa9059cbb")).toBeUndefined()
    expect(decodeCall(uint, encodeCall(uint, [1]).slice(0, -2))).toBeUndefined()
    expect(decodeCall(uint, "0x12345678")).toBeUndefined()
    expect(decodeCall(uint, "nothex")).toBeUndefined()
    expect(decodeResult(parseSignature("f() returns (bool)"), `0x${word(2n)}`)).toBeUndefined()
    expect(decodeResult(parseSignature("f() returns (address)"), `0x${word(2n ** 200n)}`)).toBeUndefined()
    expect(decodeResult(string, "0x")).toBeUndefined()
  })

  test("with a claimed length or offset past the data is undecodable at once", () => {
    const started = Date.now()
    const huge = word(2n ** 255n)
    expect(decodeResult(string, `0x${word(32n)}${huge}`)).toBeUndefined()
    expect(decodeResult(string, `0x${huge}${word(1n)}`)).toBeUndefined()
    expect(decodeResult(parseSignature("f() returns (uint256[])"), `0x${word(32n)}${word(2n ** 40n)}`)).toBeUndefined()
    expect(
      decodeResult(parseSignature("f() returns (uint256[])"), `0x${word(32n)}${word(2n ** 64n - 1n)}`),
    ).toBeUndefined()
    expect(decodeResult(parseSignature("f() returns (uint256[900000000])"), `0x${word(1n)}`)).toBeUndefined()
    expect(decodeResult(parseSignature("f() returns (bytes[])"), `0x${word(32n)}${word(2n ** 32n)}`)).toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test("whose pointers all aim at one array does not multiply into a hang", () => {
    const count = 900
    const pointers = Array.from({ length: count }, () => word(BigInt(count * 32))).join("")
    const inner = `${word(BigInt(count))}${word(7n).repeat(count)}`
    const data = `0x${word(32n)}${word(BigInt(count))}${pointers}${inner}`
    const started = Date.now()
    const result = decodeResult(parseSignature("f() returns (uint256[][])"), data)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(result === undefined || result[0]?.value instanceof Array).toBe(true)
  })

  test("over the size limit is undecodable without reading it", () => {
    const data = `0x${"00".repeat(MAX_DECODE_BYTES + 32)}`
    expect(decodeResult(parseSignature("f() returns (bytes)"), data)).toBeUndefined()
  })
})

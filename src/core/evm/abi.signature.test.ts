import { describe, expect, test } from "bun:test"
import { canonicalSignature, itemSelector, itemTopic, parseSignature } from "./abi.signature"

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

function refusal(text: string, kind?: "function" | "event" | "error"): string {
  try {
    parseSignature(text, kind)
  } catch (error) {
    expect(error).toMatchObject({ code: "invalid_argument" })
    return (error as Error).message
  }
  throw new Error(`"${text}" was accepted`)
}

describe("parseSignature", () => {
  test("a bare signature is a function", () => {
    expect(parseSignature("transfer(address,uint256)")).toEqual({
      type: "function",
      name: "transfer",
      inputs: [{ type: "address" }, { type: "uint256" }],
      outputs: [],
    })
  })

  test("a function with names, a mutability and returns", () => {
    expect(parseSignature("function balanceOf(address owner) view returns (uint256)")).toEqual({
      type: "function",
      name: "balanceOf",
      inputs: [{ name: "owner", type: "address" }],
      outputs: [{ type: "uint256" }],
      stateMutability: "view",
    })
  })

  test("outputs in a second list, with or without returns", () => {
    for (const text of ["balanceOf(address)(uint256)", "balanceOf(address) returns (uint256)"]) {
      expect(parseSignature(text)).toMatchObject({ outputs: [{ type: "uint256" }] })
    }
  })

  test("an event with indexed fields", () => {
    expect(parseSignature("event Transfer(address indexed from, address indexed to, uint256 value)")).toEqual({
      type: "event",
      name: "Transfer",
      inputs: [
        { name: "from", type: "address", indexed: true },
        { name: "to", type: "address", indexed: true },
        { name: "value", type: "uint256" },
      ],
    })
  })

  test("an error, and a bare name read as an event or an error by the caller's default", () => {
    expect(parseSignature("error Unauthorized(address)")).toEqual({
      type: "error",
      name: "Unauthorized",
      inputs: [{ type: "address" }],
    })
    expect(parseSignature("Transfer(address,address,uint256)", "event").type).toBe("event")
    expect(parseSignature("function Transfer(address)", "event").type).toBe("function")
  })

  test("tuples and arrays, named or not, and aliases", () => {
    const item = parseSignature("f((uint256,address)[],bytes32, uint[2][] ids, tuple(bool a, string b) pair)")
    expect(item.inputs).toEqual([
      {
        type: "tuple[]",
        components: [{ type: "uint256" }, { type: "address" }],
      },
      { type: "bytes32" },
      { name: "ids", type: "uint256[2][]" },
      {
        name: "pair",
        type: "tuple",
        components: [
          { name: "a", type: "bool" },
          { name: "b", type: "string" },
        ],
      },
    ])
    expect(canonicalSignature(item)).toBe("f((uint256,address)[],bytes32,uint256[2][],(bool,string))")
  })

  test("ignores data locations, visibility and a payable address", () => {
    const item = parseSignature(
      "function f(string memory s, address payable a) external payable returns (bytes calldata)",
    )
    expect(item).toMatchObject({ name: "f", stateMutability: "payable", outputs: [{ type: "bytes" }] })
    expect(canonicalSignature(item)).toBe("f(string,address)")
  })

  test("says what is wrong", () => {
    expect(refusal("")).toContain("expected a name")
    expect(refusal("transfer(address,uint256")).toContain("parentheses")
    expect(refusal("transfer(address,,uint256)")).toContain("empty")
    expect(refusal("transfer(uint7)")).toContain('unknown type "uint7"')
    expect(refusal("transfer(address,())")).toContain("no components")
    expect(refusal("transfer(uint256[0])")).toContain("array length")
    expect(refusal("transfer(address indexed a)")).toContain("indexed")
    expect(refusal("transfer(address a b)")).toContain("two names")
    expect(refusal("transfer(address) returns uint256")).toContain("parenthesised")
    expect(refusal("transfer(address) lazy")).toContain('unexpected "lazy"')
    expect(refusal("error E(address) view")).toContain("after the parameters")
    expect(refusal(`f(${"(".repeat(20)}uint256${")".repeat(20)})`)).toContain("deeper")
    expect(refusal(`f(${"uint256,".repeat(400)}bool)`)).toContain("longer than")
  })
})

describe("selectors and topics", () => {
  test("transfer(address,uint256) is 0xa9059cbb and Transfer's topic is 0xddf252ad…", () => {
    expect(itemSelector(parseSignature("transfer(address,uint256)"))).toBe("0xa9059cbb")
    expect(itemTopic(parseSignature("event Transfer(address indexed,address indexed,uint256)"))).toBe(TRANSFER_TOPIC)
  })

  test("indexed marks and names are not part of the hash, and tuples are expanded", () => {
    const named = parseSignature("event Transfer(address indexed from, address indexed to, uint256 value)")
    expect(itemTopic(named)).toBe(TRANSFER_TOPIC)
    expect(
      itemSelector(parseSignature("aggregate3((address target, bool allowFailure, bytes callData)[] calls)")),
    ).toBe("0x82ad56cb")
  })
})

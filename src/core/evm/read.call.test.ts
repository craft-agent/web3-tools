import { beforeEach, describe, expect, test } from "bun:test"
import type { ToolError } from "../errors"
import { addressWord, word } from "./abi"
import { IMPLEMENTATION_ABI, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { abiFunction, addStatic, vaultAnswers, VAULT_ABI } from "./read.contract.fixtures"
import { setupRead } from "./read.fixtures"
import { selectorOf } from "./testing.contracts"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const UNAUTHORIZED = `0x${selectorOf("Unauthorized(address)")}${addressWord(HARDHAT_ADDRESS_0)}`

beforeEach(resetVerifiedCache)

function setup() {
  const rig = setupRead()
  return {
    ...rig,
    read: async (args: Record<string, unknown>) =>
      (await rig.call({ method: "call", address: TOKEN_ADDRESS, ...args })).call!,
    lastCall: () => rig.fake.requestsOf("eth_call").at(-1) as [Record<string, string>, string],
  }
}

describe("call: the function", () => {
  test("a signature as given: encoded, simulated at one block, decoded with its declared outputs", async () => {
    const { fake, read, lastCall } = setup()
    addStatic(fake, TOKEN_ADDRESS, { "balanceOf(address)": `0x${word(5n)}` })

    const result = await read({
      function: "function balanceOf(address owner) view returns (uint256)",
      args: [HARDHAT_ADDRESS_0.toLowerCase()],
      block: 90,
    })

    expect(result).toEqual({
      chain: "ethereum",
      address: TOKEN_ADDRESS,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      function: "balanceOf(address)",
      abi: "given",
      mutability: "view",
      from: null,
      value: null,
      status: "success",
      returns: [{ name: null, type: "uint256", value: "5" }],
      returns_raw: null,
      revert: null,
      signatures: "not_needed",
      note: null,
    })
    expect(lastCall()).toEqual([
      { to: TOKEN_ADDRESS, data: `0x${selectorOf("balanceOf(address)")}${addressWord(HARDHAT_ADDRESS_0)}` },
      "0x5a",
    ])
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a bare name is found in the verified ABI, and everything is read at one block", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, vaultAnswers(HARDHAT_ADDRESS_1))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: VAULT_ABI })

    const result = await read({ function: "owner", block: 90 })

    expect(result).toMatchObject({
      function: "owner()",
      abi: "verified",
      mutability: "view",
      status: "success",
      returns: [{ name: null, type: "address", value: HARDHAT_ADDRESS_1 }],
    })
    expect(fake.stateBlocks().length).toBeGreaterThan(1)
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a proxy: a name of the implementation's ABI is found, and the proxy is called", async () => {
    const { fake, services, read, lastCall } = setup()
    addStatic(fake, TOKEN_ADDRESS, { "transfer(address,uint256)": `0x${word(1n)}` })
    fake.setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    fake.addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [] })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: IMPLEMENTATION_ABI })

    const result = await read({ function: "transfer", args: [HARDHAT_ADDRESS_1, "7"] })

    expect(result).toMatchObject({ function: "transfer(address,uint256)", abi: "verified", mutability: "nonpayable" })
    expect(result.returns).toEqual([{ name: null, type: "bool", value: true }])
    expect(lastCall()[0].to).toBe(TOKEN_ADDRESS)
  })

  test("overloads are told apart by the number of arguments", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, { "foo(uint256)": `0x${word(1n)}`, "foo(uint256,uint256)": `0x${word(2n)}` })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        abiFunction("foo", ["uint256"], ["uint256"], "view"),
        abiFunction("foo", ["uint256", "uint256"], ["uint256"], "view"),
      ],
    })
    expect((await read({ function: "foo", args: ["1"] })).function).toBe("foo(uint256)")
    expect((await read({ function: "foo", args: ["1", "2"] })).function).toBe("foo(uint256,uint256)")
    await expect(read({ function: "foo", args: ["1", "2", "3"] })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining('No function named "foo" takes 3 arguments'),
      details: { candidates: ["foo(uint256)", "foo(uint256,uint256)"] },
    })
  })

  test("an ambiguous or unknown name lists up to 10 candidate signatures and asks for a signature", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        abiFunction("bar", ["address"], [], "view"),
        abiFunction("bar", ["bytes32"], [], "view"),
        ...Array.from({ length: 12 }, (_, index) => abiFunction(`item${index}`, [], [], "view")),
      ],
    })
    await expect(read({ function: "bar", args: [HARDHAT_ADDRESS_0] })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("names 2 overloads that take 1 argument"),
      details: { candidates: ["bar(address)", "bar(bytes32)"] },
    })
    const refusal = await read({ function: "missing" }).then(
      () => undefined,
      (error: unknown) => error as ToolError,
    )
    expect(refusal?.message).toContain('The verified ABI has no function named "missing"')
    expect(refusal?.message).toContain("Pass `function` as a signature")
    expect((refusal?.details as { candidates: string[] }).candidates).toHaveLength(10)
    await expect(read({ function: "ba" })).rejects.toMatchObject({
      details: { candidates: ["bar(address)", "bar(bytes32)"] },
    })
  })

  test("no verified ABI, or sources that failed, and a bare name: pass a signature", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    await expect(read({ function: "owner" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("the contract has no verified ABI"),
    })
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    await expect(read({ function: "owner" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("the verified sources could not be read"),
    })
    await expect(read({ function: "owner()" })).resolves.toMatchObject({ abi: "given", status: "success" })
  })

  test("what is not a function signature, and wrong arguments, are invalid_argument", async () => {
    const { fake, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    await expect(read({ function: "event Deposited(uint256)" })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(read({ function: "transfer(address,uint256)", args: ["0x1"] })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("Expected 2 arguments"),
    })
    await expect(read({ function: "transfer(address,uint256)", args: ["nobody", "1"] })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("args[0]"),
    })
    await expect(read({})).rejects.toMatchObject({ code: "invalid_argument" })
    expect(fake.requestsOf("eth_call")).toHaveLength(0)
  })
})

describe("call: reverts", () => {
  test("a custom error of the verified ABI, by name and by signature", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, {}, { "mintFee(uint256)": UNAUTHORIZED })
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: VAULT_ABI })
    const expected = {
      status: "reverted",
      returns: null,
      returns_raw: null,
      signatures: "not_needed",
      revert: {
        source: "verified",
        kind: "custom",
        name: "Unauthorized",
        signature: "Unauthorized(address)",
        args: [{ name: null, type: "address", value: HARDHAT_ADDRESS_0 }],
      },
    }
    expect(await read({ function: "mintFee", args: ["5"] })).toMatchObject(expected)
    expect(await read({ function: "mintFee(uint256)", args: ["5"] })).toMatchObject({ ...expected, abi: "given" })
  })

  test("a reason from Error(string), and the sender decides whether the call reverts", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { balances: { [HARDHAT_ADDRESS_0]: 10n } })
    const args = { function: "transfer(address,uint256) returns (bool)", args: [HARDHAT_ADDRESS_1, "5"] }

    expect(await read({ ...args, from: HARDHAT_ADDRESS_1.toLowerCase() })).toMatchObject({
      status: "reverted",
      from: HARDHAT_ADDRESS_1,
      revert: { source: "known", kind: "error", message: "ERC20: transfer amount exceeds balance" },
    })
    expect(await read({ ...args, from: HARDHAT_ADDRESS_0 })).toMatchObject({
      status: "success",
      from: HARDHAT_ADDRESS_0,
      mutability: null,
      returns: [{ type: "bool", value: true }],
    })
    expect(fake.balanceOf(HARDHAT_ADDRESS_1)).toBe(0n)
  })

  test("a custom error nothing names is unknown, and the signature database's failure says so", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, {}, { "mintFee(uint256)": UNAUTHORIZED })
    const args = { function: "mintFee(uint256)", args: ["5"] }
    expect((await read(args)).revert).toMatchObject({ source: "unknown", kind: "unknown" })
    expect((await read(args)).signatures).toBe("read")
    services.signatures.failure = 500
    expect((await read(args)).signatures).toBe("not_read")
  })

  test("a revert the node gives no data with has no decoding, and says so", async () => {
    const { fake, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    fake.inject("eth_call", { error: { code: 3, message: "execution reverted" } })
    expect(await read({ function: "owner()" })).toMatchObject({
      status: "reverted",
      revert: null,
      note: "The node reverted the call and gave no revert data.",
    })
  })
})

describe("call: the value and the answer", () => {
  test("value is in the chain's native units, and never more precise than them", async () => {
    const { fake, read, lastCall } = setup()
    fake.addContract(TOKEN_ADDRESS)
    expect(await read({ function: "deposit()", value: "1.5", from: HARDHAT_ADDRESS_0 })).toMatchObject({
      value: "1.5 ETH",
      from: HARDHAT_ADDRESS_0,
    })
    expect(lastCall()[0]).toMatchObject({ from: HARDHAT_ADDRESS_0, value: "0x14d1120d7b160000" })
    expect((await read({ function: "deposit()", value: "0" })).value).toBe("0 ETH")
    expect(lastCall()[0].value).toBe("0x0")
    expect(await read({ function: "deposit()", value: "0.000000000000000001" })).toMatchObject({
      value: "0.000000000000000001 ETH",
    })
    for (const value of ["0.0000000000000000001", "-1", "1e3", ".5", "abc"]) {
      await expect(read({ function: "deposit()", value })).rejects.toMatchObject({ code: "invalid_argument" })
    }
  })

  test("an answer without declared outputs is raw bytes, cut at 1024 bytes", async () => {
    const { fake, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, { "short()": "0xabcd", "long()": `0x${"ab".repeat(1100)}` })
    expect(await read({ function: "short()" })).toMatchObject({
      returns: null,
      returns_raw: "0xabcd",
      note: null,
    })
    const long = await read({ function: "long()" })
    expect(long.returns_raw).toBe(`0x${"ab".repeat(1024)}`)
    expect(long.truncated_from).toBe(1100)
  })

  test("an answer that does not decode as the declared outputs is kept raw with a note", async () => {
    const { fake, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, { "bad()": "0x1234", "none()": "0x" })
    expect(await read({ function: "bad() returns (uint256)" })).toMatchObject({
      returns: null,
      returns_raw: "0x1234",
      note: "The answer does not decode as the declared outputs (uint256).",
    })
    expect(await read({ function: "none() returns (uint256)" })).toMatchObject({
      returns: null,
      returns_raw: "0x",
      note: expect.stringContaining("answered nothing"),
    })
  })

  test("a block that is past the head is not_found, and a pruned block is no_history", async () => {
    const { fake, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    fake.historyFrom = 50
    await expect(read({ function: "owner()", block: 500 })).rejects.toMatchObject({ code: "not_found" })
    await expect(read({ function: "owner()", block: 10 })).rejects.toMatchObject({
      code: "upstream_error",
      details: { reason: "no_history" },
    })
  })
})

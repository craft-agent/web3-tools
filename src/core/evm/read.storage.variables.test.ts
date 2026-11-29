import { beforeEach, describe, expect, test } from "bun:test"
import { word } from "./abi"
import { TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { setupRead } from "./read.fixtures"
import { fillVault, VAULT_LAYOUT } from "./read.storage.fixtures"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

/** The slots proxy detection reads to find where a layout comes from. */
const PROXY_SLOT_READS = 5

beforeEach(resetVerifiedCache)

function setup() {
  const rig = setupRead()
  rig.fake.addContract(TOKEN_ADDRESS)
  fillVault(rig.fake, TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1)
  rig.services.sourcify.add(1, TOKEN_ADDRESS, { abi: [], storageLayout: VAULT_LAYOUT })
  return {
    ...rig,
    read: async (variable: string, args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "storage", address: TOKEN_ADDRESS, slot: variable, ...args })).storage!,
  }
}

describe("storage: value types", () => {
  test("variables packed in one slot are each taken from their own bytes", async () => {
    const { read } = setup()
    const packed = (await read("owner")).raw
    const expected: Record<string, [string, unknown]> = {
      owner: ["address", HARDHAT_ADDRESS_0],
      paused: ["bool", true],
      level: ["uint8", "7"],
      delta: ["int16", "-2"],
      tag: ["bytes4", "0xdeadbeef"],
    }
    for (const [name, [type, value]] of Object.entries(expected)) {
      const offset = ["owner", "paused", "level", "delta", "tag"].indexOf(name)
      const result = await read(name)
      expect(result).toMatchObject({ variable: { name, type }, value, note: null, raw: packed })
      expect(result.variable?.offset).toBe([0, 20, 21, 22, 24][offset])
      expect(result.slot).toBe(`0x${word(0n)}`)
    }
  })

  test("an integer, an enum as its integer and a contract as its address", async () => {
    const { read } = setup()
    expect(await read("supply")).toMatchObject({ slot: `0x${word(1n)}`, value: "1234", variable: { type: "uint256" } })
    expect(await read("status")).toMatchObject({ value: "2", variable: { type: "enum Vault.Status" } })
    expect(await read("token")).toMatchObject({ value: HARDHAT_ADDRESS_1, variable: { type: "contract IToken" } })
  })

  test("a signed integer is two's complement of its own width, and an unset variable is 0", async () => {
    const { fake, services, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, 0n, 0x8000n << 176n)
    expect((await read("delta")).value).toBe("-32768")
    expect((await read("level")).value).toBe("0")
    expect((await read("paused")).value).toBe(false)
    expect((await read("owner")).value).toBe("0x0000000000000000000000000000000000000000")
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [],
      storageLayout: {
        storage: [{ label: "negative", offset: 0, slot: "20", type: "t_int" }],
        types: { t_int: { encoding: "inplace", label: "int256", numberOfBytes: "32" } },
      },
    })
    resetVerifiedCache()
    fake.setStorage(TOKEN_ADDRESS, 20n, 2n ** 256n - 1n)
    expect((await read("negative")).value).toBe("-1")
  })
})

describe("storage: strings and bytes", () => {
  test("a short string sits in its slot with its length", async () => {
    const { read } = setup()
    expect(await read("title")).toMatchObject({ value: "Hello", note: null, variable: { type: "string" } })
    expect(await read("blob")).toMatchObject({ value: "0xdeadbeef", variable: { type: "bytes" } })
  })

  test("a long string is read from keccak256(slot) at the same block", async () => {
    const { fake, read } = setup()
    const result = await read("longTitle", { block: 90 })
    expect(result.value).toBe("a".repeat(100))
    expect(result.truncated_from).toBeUndefined()
    expect(BigInt(result.raw as string)).toBe(201n)
    expect(fake.requestsOf("eth_getStorageAt")).toHaveLength(PROXY_SLOT_READS + 1 + 4)
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a value over 1024 bytes is cut, says how long it was, and reads at most 32 data slots", async () => {
    const { fake, read } = setup()
    const result = await read("hugeTitle")
    expect(result.value).toBe("b".repeat(1024))
    expect(result.truncated_from).toBe(2000)
    expect(fake.requestsOf("eth_getStorageAt")).toHaveLength(PROXY_SLOT_READS + 1 + 32)
  })

  test("a string that is not UTF-8 comes back as its bytes, marked", async () => {
    const { read } = setup()
    expect(await read("rawName")).toMatchObject({ value: "0xff", invalid_utf8: true })
  })

  test("a slot that is not a valid string is returned raw with a note", async () => {
    const { fake, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, 2n, 0x80n)
    expect(await read("title")).toMatchObject({
      value: null,
      note: "the slot does not hold a valid short string or bytes value",
    })
    fake.setStorage(TOKEN_ADDRESS, 2n, 2n ** 200n + 1n)
    expect((await read("title")).value).toBeNull()
  })

  test("an empty string is empty, not unset", async () => {
    const { fake, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, 2n, 0n)
    expect(await read("title")).toMatchObject({ value: "", note: null })
  })
})

describe("storage: values that are not derived", () => {
  test("a mapping and a struct come back as the raw word with a note, an array as its length", async () => {
    const { read } = setup()
    const note = "elements are not derived"
    expect(await read("balances")).toMatchObject({ value: null, note, raw: `0x${word(99n)}` })
    expect(await read("info")).toMatchObject({ value: null, note, raw: `0x${word(5n)}` })
    expect(await read("history")).toMatchObject({ value: "3", note, variable: { type: "uint256[]" } })
  })

  test("a type that is not known is returned raw with a note", async () => {
    const { services, read } = setup()
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [],
      storageLayout: {
        storage: [{ label: "callback", offset: 0, slot: "1", type: "t_fn" }],
        types: { t_fn: { encoding: "inplace", label: "function () external", numberOfBytes: "24" } },
      },
    })
    expect(await read("callback")).toMatchObject({
      value: null,
      note: "the type function () external is not decoded; the raw word holds the value",
    })
  })
})

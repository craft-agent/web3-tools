import { beforeEach, describe, expect, test } from "bun:test"
import { word } from "./abi"
import { IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  ZOS_ADMIN_SLOT,
  ZOS_IMPLEMENTATION_SLOT,
} from "./proxy"
import { abiFunction } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV, setupRead } from "./read.fixtures"
import { fillVault, VAULT_LAYOUT } from "./read.storage.fixtures"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

beforeEach(resetVerifiedCache)

function setup() {
  const rig = setupRead("ethereum", ALL_SOURCES_ENV)
  rig.fake.addContract(TOKEN_ADDRESS)
  return {
    ...rig,
    read: async (args: Record<string, unknown>) =>
      (await rig.call({ method: "storage", address: TOKEN_ADDRESS, ...args })).storage!,
  }
}

const hex = (value: bigint) => `0x${word(value)}`

describe("storage: a slot by position", () => {
  test("a decimal number: the word, at one block, with no source asked", async () => {
    const { fake, services, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, 1n, 1234n)

    const result = await read({ slot: "1", block: 90 })

    expect(result).toEqual({
      chain: "ethereum",
      address: TOKEN_ADDRESS,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      slot: hex(1n),
      raw: hex(1234n),
      variable: null,
      value: null,
      note: null,
    })
    expect(fake.stateBlocks()).toEqual(["0x5a"])
    expect(services.sourcify.requests).toHaveLength(0)
  })

  test("0x hex of up to 32 bytes, in any case and length", async () => {
    const { fake, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, 255n, 9n).setStorage(TOKEN_ADDRESS, 2n ** 255n, 4n)
    expect((await read({ slot: "0xFF" })).raw).toBe(hex(9n))
    expect((await read({ slot: hex(2n ** 255n) })).raw).toBe(hex(4n))
    expect((await read({ slot: "0x0" })).slot).toBe(hex(0n))
  })

  test("a named slot is the constant of its proxy pattern", async () => {
    const { fake, read } = setup()
    fake.setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    const named = {
      "eip1967.implementation": EIP1967_IMPLEMENTATION_SLOT,
      "eip1967.admin": EIP1967_ADMIN_SLOT,
      "eip1967.beacon": EIP1967_BEACON_SLOT,
      "zos.implementation": ZOS_IMPLEMENTATION_SLOT,
      "zos.admin": ZOS_ADMIN_SLOT,
    }
    for (const [name, slot] of Object.entries(named)) expect((await read({ slot: name })).slot).toBe(slot)
    const implementation = await read({ slot: "eip1967.implementation" })
    expect(BigInt(implementation.raw as string)).toBe(BigInt(IMPLEMENTATION_ADDRESS))
    expect(implementation.variable).toBeNull()
  })

  test("a slot that is none of these is invalid_argument, before any request", async () => {
    const { fake, read } = setup()
    for (const slot of [
      "0x",
      `0x${"1".repeat(65)}`,
      `${2n ** 256n}`,
      "not a name!",
      "-1",
      "1.5",
      "eip1967.other",
      "",
    ]) {
      await expect(read({ slot })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    expect(fake.requests).toHaveLength(0)
  })

  test("a past block reads the word at that block, and a pruned one is no_history", async () => {
    const { fake, read } = setup()
    fake.historyFrom = 50
    await expect(read({ slot: "0", block: 10 })).rejects.toMatchObject({ details: { reason: "no_history" } })
    expect((await read({ slot: "0", block: 60 })).block.number).toBe("60")
  })
})

describe("storage: the layout", () => {
  test("without a slot, the variables with their types, slots and offsets", async () => {
    const { fake, services, read } = setup()
    fillVault(fake, TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [], storageLayout: VAULT_LAYOUT })

    const result = await read({})

    expect(result).toMatchObject({ slot: null, raw: null, variable: null, value: null, note: null })
    expect(result.layout?.origin).toBe("contract")
    expect(result.layout?.variables_omitted).toBe(0)
    expect(result.layout?.variables.slice(0, 4)).toEqual([
      { name: "owner", type: "address", slot: "0", offset: 0 },
      { name: "paused", type: "bool", slot: "0", offset: 20 },
      { name: "level", type: "uint8", slot: "0", offset: 21 },
      { name: "delta", type: "int16", slot: "0", offset: 22 },
    ])
    expect(result.layout?.variables.at(5)).toEqual({ name: "supply", type: "uint256", slot: "1", offset: 0 })
  })

  test("a layout is cut at 80 variables and says how many it left out", async () => {
    const { services, read } = setup()
    const storage = Array.from({ length: 85 }, (_, index) => ({
      label: `v${index}`,
      offset: 0,
      slot: String(index),
      type: "t_uint256",
    }))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [], storageLayout: { storage, types: VAULT_LAYOUT.types } })
    const result = await read({})
    expect(result.layout?.variables).toHaveLength(80)
    expect(result.layout?.variables_omitted).toBe(5)
  })

  test("a proxy's layout is the implementation's, and its variables are read at the proxy", async () => {
    const { fake, services, read } = setup()
    fillVault(fake, TOKEN_ADDRESS, HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1)
    fake.setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    fake.addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [],
      storageLayout: {
        storage: [{ label: "proxyOnly", offset: 0, slot: "0", type: "t_uint256" }],
        types: VAULT_LAYOUT.types,
      },
    })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, {
      abi: [abiFunction("x", [], [], "view")],
      storageLayout: VAULT_LAYOUT,
    })

    expect((await read({})).layout?.origin).toBe("implementation")
    expect(await read({ slot: "owner", block: 90 })).toMatchObject({
      address: TOKEN_ADDRESS,
      variable: { name: "owner", type: "address", offset: 0 },
      value: HARDHAT_ADDRESS_0,
    })
    await expect(read({ slot: "proxyOnly" })).rejects.toMatchObject({ code: "invalid_argument" })
  })

  test("no layout says why: not verified, none published, a failed lookup, an unreadable layout", async () => {
    const { services, read } = setup()
    expect(await read({})).toMatchObject({
      layout: null,
      note: "the contract is not verified, so it has no storage layout",
    })

    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [] })
    resetVerifiedCache()
    expect(await read({})).toMatchObject({
      layout: null,
      note: "the verified source of the contract published no storage layout",
    })

    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [], storageLayout: { storage: [{ label: "x" }] } })
    resetVerifiedCache()
    expect((await read({})).note).toBe("the storage layout of the contract is not in the shape the compiler writes")

    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    resetVerifiedCache()
    expect((await read({})).note).toContain("the verified sources could not be read for the contract")
  })

  test("a variable name needs a layout: without one the refusal says why and to pass a slot", async () => {
    const { services, read } = setup()
    await expect(read({ slot: "owner" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("is not verified"),
    })
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    await expect(read({ slot: "owner" })).rejects.toMatchObject({
      message: expect.stringContaining("could not be read"),
    })
  })

  test("an unknown or shadowed variable name is invalid_argument naming what exists", async () => {
    const { services, read } = setup()
    const types = VAULT_LAYOUT.types
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [],
      storageLayout: {
        storage: [
          { label: "value", offset: 0, slot: "0", type: "t_uint256" },
          { label: "value", offset: 0, slot: "3", type: "t_uint256" },
          { label: "other", offset: 0, slot: "4", type: "t_uint256" },
        ],
        types,
      },
    })
    await expect(read({ slot: "missing" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining('no variable named "missing"; its variables start with: value, value, other'),
    })
    await expect(read({ slot: "value" })).rejects.toMatchObject({
      message: expect.stringContaining('2 variables named "value" (slot 0 offset 0, slot 3 offset 0)'),
    })
  })
})

import { describe, expect, test } from "bun:test"
import { keccak_256 } from "@noble/hashes/sha3.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { evmChain } from "../chains/evm"
import { word } from "./abi"
import { ADMIN_ADDRESS, HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resolveBlock } from "./block"
import {
  detectProxy,
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  ZOS_ADMIN_SLOT,
  ZOS_IMPLEMENTATION_SLOT,
} from "./proxy"
import { FakeEvmChain } from "./testing"

const ethereum = evmChain("ethereum")
const BEACON_ADDRESS = "0x1111111111111111111111111111111111111111"
const IMPLEMENTATION_SELECTOR = "5c60da1b"

const digits = (address: string) => address.slice(2).toLowerCase()
const classicProxy = (target: string) => `0x363d3d373d3d3d363d73${digits(target)}5af43d82803e903d91602b57fd5bf3`
const push0Proxy = (target: string) => `0x365f5f375f5f365f73${digits(target)}5af43d5f5f3e5f3d91602a57fd5bf3`

function labelHash(label: string): bigint {
  return BigInt(`0x${bytesToHex(keccak_256(new TextEncoder().encode(label)))}`)
}

const slotHex = (value: bigint) => `0x${word(value)}`

async function detect(fake: FakeEvmChain, address: string) {
  const client = fake.client()
  const block = await resolveBlock(client, "latest")
  fake.requests.length = 0
  return { detection: await detectProxy(client, ethereum, address, block), block }
}

describe("the slot constants", () => {
  test("are keccak256 of their labels, less 1 for EIP-1967's", () => {
    expect(EIP1967_IMPLEMENTATION_SLOT).toBe(slotHex(labelHash("eip1967.proxy.implementation") - 1n))
    expect(EIP1967_BEACON_SLOT).toBe(slotHex(labelHash("eip1967.proxy.beacon") - 1n))
    expect(EIP1967_ADMIN_SLOT).toBe(slotHex(labelHash("eip1967.proxy.admin") - 1n))
    expect(ZOS_IMPLEMENTATION_SLOT).toBe(slotHex(labelHash("org.zeppelinos.proxy.implementation")))
    expect(ZOS_ADMIN_SLOT).toBe(slotHex(labelHash("org.zeppelinos.proxy.admin")))
  })
})

describe("detectProxy", () => {
  test("an address without code is an account, and nothing else is read", async () => {
    const fake = new FakeEvmChain("ethereum")
    const { detection } = await detect(fake, HOLDER_ADDRESS)
    expect(detection).toEqual({ kind: "account", code_size: 0, proxy: null })
    expect(fake.requests.map(({ method }) => method)).toEqual(["eth_getCode"])
  })

  test("an EIP-7702 delegation is a delegated account, not a proxy", async () => {
    const fake = new FakeEvmChain("ethereum").setCode(HOLDER_ADDRESS, `0xef0100${digits(IMPLEMENTATION_ADDRESS)}`)
    const { detection } = await detect(fake, HOLDER_ADDRESS)
    expect(detection).toEqual({
      kind: "delegated_account",
      code_size: 23,
      delegate_to: IMPLEMENTATION_ADDRESS,
      proxy: null,
    })
  })

  test("a contract that is no proxy", async () => {
    const fake = new FakeEvmChain("ethereum").addContract(TOKEN_ADDRESS)
    expect((await detect(fake, TOKEN_ADDRESS)).detection).toEqual({ kind: "contract", code_size: 5, proxy: null })
  })

  test("an EIP-1167 minimal proxy, by its code, in both byte layouts", async () => {
    const fake = new FakeEvmChain("ethereum")
      .setCode(TOKEN_ADDRESS, classicProxy(IMPLEMENTATION_ADDRESS))
      .setCode(ADMIN_ADDRESS, push0Proxy(IMPLEMENTATION_ADDRESS))
    expect((await detect(fake, TOKEN_ADDRESS)).detection).toEqual({
      kind: "contract",
      code_size: 45,
      proxy: { type: "eip1167", implementation: IMPLEMENTATION_ADDRESS },
    })
    expect(fake.requests.map(({ method }) => method)).toEqual(["eth_getCode"])
    expect((await detect(fake, ADMIN_ADDRESS)).detection).toEqual({
      kind: "contract",
      code_size: 44,
      proxy: { type: "eip1167", implementation: IMPLEMENTATION_ADDRESS },
    })
  })

  test("code that only resembles a minimal proxy is no proxy", async () => {
    const fake = new FakeEvmChain("ethereum").setCode(TOKEN_ADDRESS, `${classicProxy(IMPLEMENTATION_ADDRESS)}00`)
    expect((await detect(fake, TOKEN_ADDRESS)).detection.proxy).toBeNull()
  })

  test("an EIP-1967 proxy with its implementation and its admin", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .setStorage(TOKEN_ADDRESS, EIP1967_ADMIN_SLOT, BigInt(ADMIN_ADDRESS))
    expect((await detect(fake, TOKEN_ADDRESS)).detection).toEqual({
      kind: "contract",
      code_size: 5,
      proxy: { type: "eip1967", implementation: IMPLEMENTATION_ADDRESS, admin: ADMIN_ADDRESS },
    })
  })

  test("an EIP-1967 proxy without an admin has admin null, and the implementation wins over a beacon", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .setStorage(TOKEN_ADDRESS, EIP1967_BEACON_SLOT, BigInt(BEACON_ADDRESS))
    expect((await detect(fake, TOKEN_ADDRESS)).detection.proxy).toEqual({
      type: "eip1967",
      implementation: IMPLEMENTATION_ADDRESS,
      admin: null,
    })
  })

  test("a beacon proxy: the beacon's implementation() is read at the block of the slots", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_BEACON_SLOT, BigInt(BEACON_ADDRESS))
      .addContract(BEACON_ADDRESS, {
        kind: "static",
        answers: new Map([[IMPLEMENTATION_SELECTOR, `0x${word(BigInt(IMPLEMENTATION_ADDRESS))}`]]),
      })
    const { detection, block } = await detect(fake, TOKEN_ADDRESS)
    expect(detection.proxy).toEqual({
      type: "eip1967_beacon",
      implementation: IMPLEMENTATION_ADDRESS,
      beacon: BEACON_ADDRESS,
      admin: null,
    })
    expect(fake.requestsOf("eth_call")).toHaveLength(1)
    expect(new Set(fake.stateBlocks())).toEqual(new Set([block.tag]))
  })

  test("a beacon that does not answer leaves the implementation null", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_BEACON_SLOT, BigInt(BEACON_ADDRESS))
      .addContract(BEACON_ADDRESS, { kind: "static", answers: new Map() })
    expect((await detect(fake, TOKEN_ADDRESS)).detection.proxy).toEqual({
      type: "eip1967_beacon",
      implementation: null,
      beacon: BEACON_ADDRESS,
      admin: null,
    })
  })

  test("an OpenZeppelin proxy of the older slots", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, ZOS_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .setStorage(TOKEN_ADDRESS, ZOS_ADMIN_SLOT, BigInt(ADMIN_ADDRESS))
    expect((await detect(fake, TOKEN_ADDRESS)).detection.proxy).toEqual({
      type: "zos",
      implementation: IMPLEMENTATION_ADDRESS,
      admin: ADMIN_ADDRESS,
    })
  })

  test("a slot that holds more than an address is not read as one", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, 2n ** 200n + 1n)
    expect((await detect(fake, TOKEN_ADDRESS)).detection.proxy).toBeNull()
  })

  test("reads every value at the one block it was given, in the past as well", async () => {
    const fake = new FakeEvmChain("ethereum")
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    const client = fake.client()
    const block = await resolveBlock(client, 90)
    fake.requests.length = 0
    await detectProxy(client, ethereum, TOKEN_ADDRESS, block)
    expect(fake.stateBlocks()).toHaveLength(6)
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a node that keeps no state for the block fails as no_history", async () => {
    const fake = new FakeEvmChain("ethereum", { historyFrom: 95 }).addContract(TOKEN_ADDRESS)
    const client = fake.client()
    const block = await resolveBlock(client, 90)
    await expect(detectProxy(client, ethereum, TOKEN_ADDRESS, block)).rejects.toMatchObject({
      code: "upstream_error",
      details: { reason: "no_history" },
    })
  })
})

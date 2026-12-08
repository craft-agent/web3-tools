import { abiString, word } from "./abi"
import { parseEvmAddress } from "./address"
import { TOKEN_ADDRESS } from "./abi.fixtures"
import type { FetchLike } from "../http/transport"
import { invoke } from "../tool"
import { defineEvmRead } from "./read"
import { abiFunction } from "./read.contract.fixtures"
import { CTX } from "./read.fixtures"
import type { RiskResult } from "./read.risk.schema"
import { FakeEvmChain } from "./testing"
import { FakeServices } from "./testing.services"

/** The `chain` the risk tests read: Ethereum, which has Multicall3. */
const CHAIN = "ethereum"

/** The address with the number `n`, in checksum case. */
export function addressOf(n: number): string {
  return parseEvmAddress(`0x${n.toString(16).padStart(40, "0")}`)
}

export const SAFE = addressOf(0x5afe)
export const TIMELOCK = addressOf(0x71)
export const OTHER_CONTRACT = addressOf(0xc0)
export const BEACON = addressOf(0xbeac)

/** A getter with no arguments of the given result type, as a verified ABI lists it. */
export const getter = (name: string, type = "address") => abiFunction(name, [], [type], "view")

/** A write function as a verified ABI lists it. */
export const write = (name: string, inputs: string[] = []) => abiFunction(name, inputs, [], "nonpayable")

/** The getters a token answers: name, symbol, decimals and total supply. */
export const TOKEN_GETTERS = [
  getter("name", "string"),
  getter("symbol", "string"),
  getter("decimals", "uint8"),
  getter("totalSupply", "uint256"),
]

/** What a token with 18 decimals and a supply of 1,000,000 units answers. */
export const TOKEN_ANSWERS: Record<string, string> = {
  "name()": abiString("Tkn"),
  "symbol()": abiString("TKN"),
  "decimals()": `0x${word(18n)}`,
  "totalSupply()": `0x${word(1_000_000n)}`,
}

/** The return data of a getter that answers `address`, or a number. */
export const answerOf = (value: string | bigint) => `0x${word(BigInt(value))}`

/** What a Safe answers: its threshold and its owners. */
export function safeAnswers(threshold: number, owners: string[]): Record<string, string> {
  const list = `0x${word(32n)}${word(BigInt(owners.length))}${owners.map((owner) => word(BigInt(owner))).join("")}`
  return { "getThreshold()": answerOf(BigInt(threshold)), "getOwners()": list }
}

/** What a node that is down fails: the code of some addresses, and some of the `eth_call` requests, counted from 1. */
export type Outages = { failCodeOf?: readonly string[]; failCalls?: readonly number[] }

/**
 * A fake chain, the fake services and `risk`, a call of `web3_evm_read`'s `risk` method on `TOKEN_ADDRESS` unless
 * `token` is given, over a node with the `outages` given; `env` is the environment its keys are read from.
 */
export function setupRisk({ failCodeOf = [], failCalls = [] }: Outages = {}, env: Record<string, string> = {}) {
  const fake = new FakeEvmChain(CHAIN)
  const services = new FakeServices()
  const failing = failCodeOf.map((address) => address.toLowerCase())
  let calls = 0
  const wrapped: FetchLike = async (url, init) => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as { method?: string; params?: unknown[] }) : {}
    const target = String(body.params?.[0]).toLowerCase()
    if (body.method === "eth_call") calls += 1
    const down =
      (body.method === "eth_getCode" && failing.includes(target)) ||
      (body.method === "eth_call" && failCalls.includes(calls))
    return down ? new Response("down", { status: 500 }) : fake.fetch(url, init)
  }
  const tool = defineEvmRead({ fetch: services.fetch(wrapped), env })
  const risk = async (args: Record<string, unknown> = {}): Promise<RiskResult> =>
    (await invoke(tool, { method: "risk", chain: CHAIN, token: TOKEN_ADDRESS, ...args }, CTX)).risk!
  return { fake, services, risk }
}

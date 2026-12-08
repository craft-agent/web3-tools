import { beforeEach, describe, expect, test } from "bun:test"
import { TOKEN_ABI } from "./abi.fixtures"
import { itemTopic, parseSignature } from "./abi.signature"
import { resetVerifiedCache } from "./abi.sources"
import { MAX_ABI_LOOKUPS, MAX_EVENTS } from "./read.transaction.limits"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { nativeTransferLog, transferLog } from "./read.fixtures"
import { ALICE, BOB, setupTransaction, TX_BLOCK } from "./read.transaction.fixtures"
import type { FakeLog } from "./testing"

const FROZEN_TOPIC = itemTopic(parseSignature("event Frozen(address who)"))
const UNKNOWN_TOPIC = `0x${"ab".repeat(32)}`

/** The `n`th contract of a run of them: a checksum-case address. */
const emitter = (n: number) => `0x${"1".repeat(39)}${n.toString(16)}`

const frozenLog = (address: string): FakeLog => ({
  address,
  topics: [FROZEN_TOPIC, `0x${"0".repeat(24)}${ALICE.slice(2).toLowerCase()}`],
  data: "0x",
})

beforeEach(resetVerifiedCache)

describe("transaction: events", () => {
  test("logs are decoded through their emitter's verified ABI, else the known standards, else listed with their data", async () => {
    const { fake, services, add, read } = setupTransaction()
    const verified = emitter(1)
    fake.addContract(verified)
    services.sourcify.add(1, verified, { abi: TOKEN_ABI })
    const hash = add({
      logs: [
        frozenLog(verified),
        transferLog(emitter(2), ALICE, BOB, 3n),
        { address: emitter(3), topics: [UNKNOWN_TOPIC], data: "0x1234" },
        { address: emitter(3), topics: [], data: "0x" },
      ],
    })

    const { events, emitters } = await read(hash)

    expect(events?.map(({ decoding }) => decoding.source)).toEqual(["verified", "known", "unknown", "unknown"])
    expect(events?.[0]).toMatchObject({
      index: 0,
      address: verified,
      decoding: { source: "verified", name: "Frozen", origin: "contract", inputs: [{ name: "who", value: ALICE }] },
      signatures: "not_needed",
    })
    expect(events?.[2]).toMatchObject({ index: 2, topics: [UNKNOWN_TOPIC], data: "0x1234", signatures: "read" })
    expect(events?.[3]).toMatchObject({ index: 3, topics: [], signatures: "not_needed" })
    expect(events?.[3]).not.toHaveProperty("data")
    expect(emitters?.map(({ address }) => address)).toEqual([verified, emitter(2), emitter(3)])
    expect(emitters?.[0]?.abi.contract.status).toBe("verified")
    expect(emitters?.[1]?.abi.contract.status).toBe("unverified")
  })

  test("a chain's own log of a native transfer decodes as Transfer, is marked, and is no emitter nor token", async () => {
    const { services, add, read } = setupTransaction()
    const hash = add({ value: 10n ** 18n, gasUsed: 21_000n, logs: [nativeTransferLog(ALICE, BOB, 10n ** 18n)] })

    const transaction = await read(hash)

    expect(transaction.events).toHaveLength(1)
    expect(transaction.events?.[0]).toMatchObject({
      address: NATIVE_TRANSFER_LOG_ADDRESS,
      decoding: {
        source: "known",
        name: "Transfer",
        inputs: [{ value: ALICE }, { value: BOB }, { value: String(10n ** 18n) }],
      },
      native_transfer: true,
    })
    expect(transaction.emitters).toEqual([])
    expect(transaction.abi_lookups_omitted).toBe(0)
    expect(services.sourcify.requests).toHaveLength(0)
    expect(services.etherscan.requests).toHaveLength(0)
    expect(transaction.balance_changes?.tokens).toEqual([])
    expect(transaction.balance_changes?.native).toEqual([
      { address: ALICE, change: "-1.00042 ETH" },
      { address: BOB, change: "+1 ETH" },
    ])
  })

  test("beside a token's Transfer only a chain's own log is marked, and only the token is a token", async () => {
    const { fake, add, read } = setupTransaction()
    fake.addErc20(emitter(1), { symbol: "AAA", decimals: 0 })
    const hash = add({ logs: [nativeTransferLog(ALICE, BOB, 1n), transferLog(emitter(1), ALICE, BOB, 4n)] })

    const transaction = await read(hash)

    expect(transaction.events?.map((event) => event.native_transfer)).toEqual([true, undefined])
    expect(transaction.emitters?.map(({ address }) => address)).toEqual([emitter(1)])
    expect(transaction.balance_changes?.tokens.map(({ token }) => token)).toEqual([emitter(1)])
  })

  test("a log nothing decodes but the signature database's guess says so", async () => {
    const { services, add, read } = setupTransaction()
    const topic = itemTopic(parseSignature("event Pinged(address who)"))
    services.signatures.add(topic, "Pinged(address)")
    const hash = add({
      logs: [{ address: emitter(1), topics: [topic, `0x${"0".repeat(24)}${BOB.slice(2).toLowerCase()}`], data: "0x" }],
    })
    const { events } = await read(hash)
    expect(events?.[0]?.decoding).toMatchObject({ source: "guessed", candidates: [{ name: "Pinged" }] })
  })

  test(`at most ${MAX_EVENTS} logs are listed, and the rest counted`, async () => {
    const { add, read } = setupTransaction()
    const hash = add({
      logs: Array.from({ length: MAX_EVENTS + 20 }, (_, index) =>
        transferLog(emitter(1), ALICE, BOB, BigInt(index + 1)),
      ),
    })
    const transaction = await read(hash)
    expect(transaction.events).toHaveLength(MAX_EVENTS)
    expect(transaction.events?.[MAX_EVENTS - 1]?.index).toBe(MAX_EVENTS - 1)
    expect(transaction.events_omitted).toBe(20)
  })

  test(`the ABI of at most ${MAX_ABI_LOOKUPS} emitters is looked up; the logs of the others are decoded without it, and counted`, async () => {
    const { fake, services, add, read } = setupTransaction()
    const emitters = Array.from({ length: MAX_ABI_LOOKUPS + 2 }, (_, index) => emitter(index + 1))
    for (const address of emitters) {
      fake.addContract(address)
      services.sourcify.add(1, address, { abi: TOKEN_ABI })
    }
    const hash = add({ logs: emitters.map(frozenLog) })

    const transaction = await read(hash)

    expect(transaction.events?.map(({ decoding }) => decoding.source as string)).toEqual([
      ...Array.from({ length: MAX_ABI_LOOKUPS }, () => "verified"),
      "unknown",
      "unknown",
    ])
    expect(transaction.emitters).toHaveLength(MAX_ABI_LOOKUPS)
    expect(transaction.abi_lookups_omitted).toBe(2)
    expect(transaction.not_read).toEqual(["internal_transfers", "event_abi"])
    expect(services.sourcify.requests).toHaveLength(MAX_ABI_LOOKUPS)
  })

  test("a contract that is the call's target and an emitter is looked up once", async () => {
    const { fake, services, add, read } = setupTransaction()
    const contract = emitter(1)
    fake.addContract(contract)
    services.sourcify.add(1, contract, { abi: TOKEN_ABI })
    const hash = add({ to: contract, data: `0x${"00".repeat(3)}`, logs: [frozenLog(contract)] })
    await read(hash)
    expect(services.sourcify.requests).toHaveLength(1)
  })

  test("a lookup that failed leaves the emitter's logs decoded from the known standards, and says not_read", async () => {
    const { fake, services, add, read } = setupTransaction()
    const contract = emitter(1)
    fake.addContract(contract)
    services.sourcify.fail(1, contract, 500)
    const { emitters } = await read(add({ logs: [transferLog(contract, ALICE, BOB, 1n)] }))
    expect(emitters?.[0]?.abi.contract.status).toBe("not_read")
  })

  test("a node that keeps no state for the block: the ABI is not read, and the read still stands", async () => {
    const { fake, services, add, read } = setupTransaction()
    const contract = emitter(1)
    fake.addContract(contract)
    services.sourcify.add(1, contract, { abi: TOKEN_ABI })
    const hash = add({
      to: contract,
      data: "0x12345678",
      logs: [frozenLog(contract), transferLog(contract, ALICE, BOB, 1n)],
    })
    fake.historyFrom = Number(TX_BLOCK) + 1

    const transaction = await read(hash)

    expect(transaction).toMatchObject({
      status: "confirmed",
      call: { abi: null, decoding: { source: "unknown" } },
      emitters: [],
      not_read: ["internal_transfers", "call_abi", "event_abi", "token_facts"],
    })
    expect(transaction.events?.map(({ decoding }) => decoding.source)).toEqual(["unknown", "known"])
  })
})

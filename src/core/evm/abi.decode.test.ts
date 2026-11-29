import { describe, expect, test } from "bun:test"
import { word } from "./abi"
import { encodeCall } from "./abi.codec"
import { decodeCalldata, decodeEventLog, decodeRevertData } from "./abi.decode"
import { TOKEN_ABI } from "./abi.fixtures"
import { normalizeAbi } from "./abi.normalize"
import { itemTopic, parseSignature } from "./abi.signature"
import type { MergedAbiItem } from "./proxy"
import { FakeSignatureDatabase } from "./testing.services"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

const addressTopic = (address: string) => `0x${word(BigInt(address))}`
const transferCall = encodeCall(parseSignature("transfer(address,uint256)"), [ALICE, "7"])
const merged = (origin: MergedAbiItem["origin"] = "contract"): MergedAbiItem[] =>
  normalizeAbi(TOKEN_ABI).abi.map((item) => ({ item, origin, notice: null }))

function setup() {
  const database = new FakeSignatureDatabase()
  return { database, deps: { fetch: database.fetch, env: {} } }
}

describe("decodeCalldata", () => {
  test("through the verified ABI, with its origin and its notice", async () => {
    const { database, deps } = setup()
    const abi = merged("implementation").map((entry) => ({ ...entry, notice: { text: "Moves tokens." } }))
    const { decoding, signatures } = await decodeCalldata(transferCall, { abi, deps })
    expect(decoding).toEqual({
      source: "verified",
      selector: "0xa9059cbb",
      origin: "implementation",
      name: "transfer",
      signature: "transfer(address,uint256)",
      inputs: [
        { name: "to", type: "address", value: ALICE },
        { name: "value", type: "uint256", value: "7" },
      ],
      notice: { text: "Moves tokens." },
    })
    expect(signatures).toBe("not_needed")
    expect(database.requests).toHaveLength(0)
  })

  test("a verified item whose arguments do not decode says so, and no guess is made", async () => {
    const { database, deps } = setup()
    database.add("0xa9059cbb", "transfer(address,uint256)")
    const { decoding, signatures } = await decodeCalldata(transferCall.slice(0, -2), { abi: merged(), deps })
    expect(decoding).toMatchObject({ source: "verified", name: "transfer", inputs: null })
    expect(signatures).toBe("not_needed")
    expect(database.requests).toHaveLength(0)
  })

  test("a known standard without an ABI", async () => {
    const { database, deps } = setup()
    const { decoding, signatures } = await decodeCalldata(transferCall, { deps })
    expect(decoding).toMatchObject({ source: "known", name: "transfer", signature: "transfer(address,uint256)" })
    expect(decoding.inputs?.[1]).toEqual({ name: "value", type: "uint256", value: "7" })
    expect(signatures).toBe("not_needed")
    expect(database.requests).toHaveLength(0)
  })

  test("guesses from the signature database: candidates decoded, one that does not decode dropped", async () => {
    const { database, deps } = setup()
    const data = encodeCall(parseSignature("swap(address,uint256)"), [ALICE, 5])
    const selector = data.slice(0, 10)
    database.add(selector, "swap(address,uint256)", "swap2(address,address,uint256)")
    const { decoding, signatures } = await decodeCalldata(data, { deps })
    expect(signatures).toBe("read")
    expect(decoding).toEqual({
      source: "guessed",
      selector,
      candidates: [
        {
          name: "swap",
          signature: "swap(address,uint256)",
          inputs: [
            { name: null, type: "address", value: ALICE },
            { name: null, type: "uint256", value: "5" },
          ],
        },
      ],
      candidates_dropped: 1,
      candidates_omitted: 0,
    })
  })

  test("a known selector with data that does not fit is looked up in the database", async () => {
    const { database, deps } = setup()
    database.add("0xa9059cbb", "transfer(address,uint256)")
    const { decoding } = await decodeCalldata("0xa9059cbb00", { deps })
    expect(database.requests).toHaveLength(1)
    expect(decoding).toMatchObject({ source: "unknown", selector: "0xa9059cbb", candidates_dropped: 1 })
  })

  test("unknown when the database has no name, and the lookup is not_read when it failed", async () => {
    const { database, deps } = setup()
    expect(await decodeCalldata("0x12345678", { deps })).toEqual({
      decoding: { source: "unknown", selector: "0x12345678", candidates_dropped: 0, candidates_omitted: 0 },
      signatures: "read",
    })
    database.failure = 500
    expect(await decodeCalldata("0x12345678", { deps })).toEqual({
      decoding: { source: "unknown", selector: "0x12345678" },
      signatures: "not_read",
    })
  })

  test("data shorter than a selector is unknown and asks nothing", async () => {
    const { database, deps } = setup()
    expect(await decodeCalldata("0x", { deps })).toEqual({
      decoding: { source: "unknown", selector: null },
      signatures: "not_needed",
    })
    expect((await decodeCalldata("0x1234", { deps })).decoding.selector).toBeNull()
    expect(database.requests).toHaveLength(0)
  })
})

describe("decodeEventLog", () => {
  const erc20Topics = [TRANSFER_TOPIC, addressTopic(ALICE), addressTopic(BOB)]
  const amount = `0x${word(9n)}`

  test("tells an ERC-20 Transfer from an ERC-721 one by the topics", async () => {
    const { deps } = setup()
    const erc20 = await decodeEventLog(erc20Topics, amount, { deps })
    expect(erc20.decoding).toMatchObject({ source: "known", name: "Transfer", topic: TRANSFER_TOPIC })
    expect(erc20.decoding.inputs?.map(({ name, value }) => [name, value])).toEqual([
      ["from", ALICE],
      ["to", BOB],
      ["value", "9"],
    ])
    const erc721 = await decodeEventLog([...erc20Topics, `0x${word(9n)}`], "0x", { deps })
    expect(erc721.decoding.inputs?.map(({ name }) => name)).toEqual(["from", "to", "tokenId"])
    expect(erc721.signatures).toBe("not_needed")
  })

  test("through the verified ABI", async () => {
    const { deps } = setup()
    const topic = itemTopic(parseSignature("event Frozen(address indexed who)"))
    const { decoding } = await decodeEventLog([topic, addressTopic(ALICE)], "0x", { abi: merged(), deps })
    expect(decoding).toMatchObject({
      source: "verified",
      origin: "contract",
      name: "Frozen",
      inputs: [{ name: "who", type: "address", value: ALICE }],
    })
  })

  test("a verified event whose log does not decode says so, with no guess", async () => {
    const { database, deps } = setup()
    const topic = itemTopic(parseSignature("event Frozen(address indexed who)"))
    database.add(topic, "Frozen(address)")
    const { decoding, signatures } = await decodeEventLog([topic], "0x", { abi: merged(), deps })
    expect(decoding).toMatchObject({ source: "verified", name: "Frozen", inputs: null })
    expect(signatures).toBe("not_needed")
    expect(database.requests).toHaveLength(0)
  })

  test("guesses an event, assuming the first fields are the indexed ones, and marks it", async () => {
    const { database, deps } = setup()
    const item = parseSignature("Sync(address,uint256,uint256)", "event")
    const topic = itemTopic(item)
    database.add(topic, "Sync(address,uint256,uint256)", "Sync(address,uint256,uint256,uint256,uint256)")
    const data = `0x${word(5n)}${word(6n)}`
    const { decoding, signatures } = await decodeEventLog([topic, addressTopic(ALICE)], data, { deps })
    expect(signatures).toBe("read")
    expect(decoding).toEqual({
      source: "guessed",
      topic,
      candidates: [
        {
          name: "Sync",
          signature: "Sync(address,uint256,uint256)",
          indexed_assumed: true,
          inputs: [
            { name: null, type: "address", value: ALICE },
            { name: null, type: "uint256", value: "5" },
            { name: null, type: "uint256", value: "6" },
          ],
        },
      ],
      candidates_dropped: 1,
      candidates_omitted: 0,
    })
  })

  test("unknown when the lookup failed, and says it was not read", async () => {
    const { database, deps } = setup()
    database.failure = 429
    const topic = `0x${"22".repeat(32)}`
    expect(await decodeEventLog([topic], "0x", { deps })).toEqual({
      decoding: { source: "unknown", topic },
      signatures: "not_read",
    })
  })
})

describe("decodeRevertData", () => {
  const abi = merged()
  const denied = encodeCall(parseSignature("Denied(address)"), [ALICE])

  test("Error and Panic are known, and an empty revert says so", async () => {
    const { deps } = setup()
    const reason = encodeCall(parseSignature("Error(string)"), ["nope"])
    expect((await decodeRevertData(reason, { deps })).decoding).toEqual({
      source: "known",
      kind: "error",
      selector: "0x08c379a0",
      message: "nope",
    })
    expect((await decodeRevertData(`0x4e487b71${word(0x32n)}`, { deps })).decoding).toMatchObject({
      kind: "panic",
      code: "0x32",
      meaning: expect.stringContaining("out of bounds"),
    })
    expect((await decodeRevertData("0x", { deps })).decoding).toEqual({
      source: "known",
      kind: "empty",
      selector: null,
    })
    expect((await decodeRevertData("0x08c379a0ff", { deps })).decoding).toMatchObject({ kind: "error", message: null })
  })

  test("a custom error of the verified ABI, and one whose arguments do not decode", async () => {
    const { database, deps } = setup()
    expect((await decodeRevertData(denied, { abi, deps })).decoding).toMatchObject({
      source: "verified",
      kind: "custom",
      origin: "contract",
      name: "Denied",
      signature: "Denied(address)",
      args: [{ name: "who", type: "address", value: ALICE }],
    })
    const broken = await decodeRevertData(`${denied}00`, { abi, deps })
    expect(broken.decoding).toMatchObject({ source: "verified", kind: "custom", name: "Denied", args: null })
    expect(database.requests).toHaveLength(0)
  })

  test("guesses an error from the database, and is unknown without a candidate", async () => {
    const { database, deps } = setup()
    database.add(denied.slice(0, 10), "Denied(address)")
    const guessed = await decodeRevertData(denied, { deps })
    expect(guessed.signatures).toBe("read")
    expect(guessed.decoding).toMatchObject({
      source: "guessed",
      kind: "custom",
      selector: denied.slice(0, 10),
      candidates: [
        { name: "Denied", signature: "Denied(address)", args: [{ name: null, type: "address", value: ALICE }] },
      ],
    })
    const other = await decodeRevertData("0xdeadbeef00", { deps })
    expect(other.decoding).toMatchObject({
      source: "unknown",
      kind: "unknown",
      selector: "0xdeadbeef",
      data: "0xdeadbeef00",
    })
  })

  test("unknown data whose lookup failed is not_read", async () => {
    const { database, deps } = setup()
    database.failure = "timeout"
    const { decoding, signatures } = await decodeRevertData("0xdeadbeef00", { deps: { ...deps, timeoutMs: 20 } })
    expect(signatures).toBe("not_read")
    expect(decoding).toMatchObject({ source: "unknown", kind: "unknown", selector: "0xdeadbeef" })
  })
})

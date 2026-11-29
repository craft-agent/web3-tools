import { describe, expect, test } from "bun:test"
import { lookupSignatures } from "./abi.signatures"
import { FakeSignatureDatabase } from "./testing.services"

const TRANSFER = "0xa9059cbb"
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

function setup() {
  const database = new FakeSignatureDatabase()
  return { database, deps: { fetch: database.fetch, env: {} } }
}

describe("lookupSignatures", () => {
  test("asks for functions and events with filter on, and reads a name as an item", async () => {
    const { database, deps } = setup()
    database.add(TRANSFER, "transfer(address,uint256)")
    database.add(TRANSFER_TOPIC, "Transfer(address,address,uint256)")

    const lookup = await lookupSignatures([TRANSFER.toUpperCase().replace("0X", "0x")], [TRANSFER_TOPIC], deps)

    expect(database.requests).toHaveLength(1)
    expect(database.requests[0]?.path).toBe("/signature-database/v1/lookup")
    expect(database.requests[0]?.query).toEqual({ function: TRANSFER, event: TRANSFER_TOPIC, filter: "true" })
    const fn = lookup.functions.get(TRANSFER)
    expect(fn).toMatchObject({ status: "read", dropped: 0 })
    expect(fn?.status === "read" && fn.candidates[0]).toMatchObject({
      signature: "transfer(address,uint256)",
      verified: true,
      item: { type: "function", name: "transfer" },
    })
    const event = lookup.events.get(TRANSFER_TOPIC)
    expect(event?.status === "read" && event.candidates[0]?.item.type).toBe("event")
  })

  test("orders candidates with a verified contract first, keeps at most 3 and says how many it left out", async () => {
    // Four names that really have the selector of transfer(address,uint256).
    const { database, deps } = setup()
    database.add(
      TRANSFER,
      { name: "transfer(address,uint256)", hasVerifiedContract: false },
      { name: "many_msg_babbage(bytes1)", hasVerifiedContract: false },
      { name: "func_2093253501(bytes)", hasVerifiedContract: true },
      { name: "join_tg_invmru_haha_fd06787(address,bool)", hasVerifiedContract: true },
      { name: "func_2093253501(bytes)", hasVerifiedContract: true },
    )
    const answer = (await lookupSignatures([TRANSFER], [], deps)).functions.get(TRANSFER)
    expect(answer).toMatchObject({ status: "read", dropped: 0, omitted: 1 })
    expect(answer?.status === "read" && answer.candidates.map(({ signature }) => signature)).toEqual([
      "func_2093253501(bytes)",
      "join_tg_invmru_haha_fd06787(address,bool)",
      "transfer(address,uint256)",
    ])
  })

  test("drops a name that does not parse, or whose hash is not the one asked, and counts it", async () => {
    const { database, deps } = setup()
    database.add(
      TRANSFER,
      "transfer(address,uint256)",
      "not a signature",
      "transfer(uint7)",
      "approve(address,uint256)",
      "event Transfer(address)",
    )
    const answer = (await lookupSignatures([TRANSFER], [], deps)).functions.get(TRANSFER)
    expect(answer).toMatchObject({ status: "read", dropped: 4, omitted: 0 })
    expect(answer?.status === "read" && answer.candidates.map(({ signature }) => signature)).toEqual([
      "transfer(address,uint256)",
    ])
  })

  test("a hash with no names is read, with no candidates", async () => {
    const { deps } = setup()
    const lookup = await lookupSignatures(["0x00000001"], [`0x${"11".repeat(32)}`], deps)
    expect(lookup.functions.get("0x00000001")).toEqual({ status: "read", candidates: [], dropped: 0, omitted: 0 })
    expect(lookup.events.get(`0x${"11".repeat(32)}`)).toEqual({
      status: "read",
      candidates: [],
      dropped: 0,
      omitted: 0,
    })
  })

  test("sends at most 100 hashes in a request", async () => {
    const { database, deps } = setup()
    const selectors = Array.from({ length: 150 }, (_, index) => `0x${index.toString(16).padStart(8, "0")}`)
    const topics = Array.from({ length: 60 }, (_, index) => `0x${index.toString(16).padStart(64, "0")}`)
    const lookup = await lookupSignatures([...selectors, selectors[0] as string], topics, deps)
    const sizes = database.requests.map(
      ({ query }) => (query.function?.split(",").length ?? 0) + (query.event?.split(",").length ?? 0),
    )
    expect(sizes.sort()).toEqual([10, 100, 100])
    expect(lookup.functions.size).toBe(150)
    expect(lookup.events.size).toBe(60)
  })

  test("a failure makes the hashes not_read, never no candidates", async () => {
    for (const failure of [429, 500, "timeout", "malformed"] as const) {
      const { database, deps } = setup()
      database.add(TRANSFER, "transfer(address,uint256)")
      database.failure = failure
      const lookup = await lookupSignatures([TRANSFER], [TRANSFER_TOPIC], { ...deps, timeoutMs: 20 })
      expect(lookup.functions.get(TRANSFER)?.status).toBe("not_read")
      expect(lookup.events.get(TRANSFER_TOPIC)?.status).toBe("not_read")
    }
  })

  test("asks for nothing when there is nothing to ask", async () => {
    const { database, deps } = setup()
    const lookup = await lookupSignatures([], [], deps)
    expect(database.requests).toHaveLength(0)
    expect(lookup.functions.size + lookup.events.size).toBe(0)
  })
})

import { describe, expect, test } from "bun:test"
import { FAKE_FILLS_CAP, FAKE_FILLS_KEPT, FakeVenue } from "./testing"

const USER = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"
const NEVER_SEEN = "0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"
const BASE = Date.UTC(2026, 5, 10)
const EVER = Number.MAX_SAFE_INTEGER

async function ask(fake: FakeVenue, body: unknown): Promise<{ status: number; json: unknown }> {
  const response = await fake.fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json().catch(() => undefined) }
}

type Fill = { tid: number; oid: number; time: number; sz: string; fee: string }

describe("FakeVenue's fills of an account", () => {
  test("an address nothing set up has none, whichever way they are asked for", async () => {
    const fake = new FakeVenue()

    expect((await ask(fake, { type: "userFills", user: NEVER_SEEN })).json).toEqual([])
    expect((await ask(fake, { type: "userFillsByTime", user: NEVER_SEEN, startTime: 0, endTime: EVER })).json).toEqual(
      [],
    )
  })

  test("come newest first from `userFills` and oldest first from `userFillsByTime`, many sharing a millisecond", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER).addFillRun({ count: 6, from: BASE, stepMs: 1000, perStep: 3 })
    const newest = (await ask(fake, { type: "userFills", user: USER })).json as Fill[]
    const window = (await ask(fake, { type: "userFillsByTime", user: USER, startTime: BASE, endTime: BASE + 1000 }))
      .json as Fill[]

    expect(newest.map((fill) => fill.tid)).toEqual([6, 5, 4, 3, 2, 1])
    expect(window.map((fill) => fill.tid)).toEqual([1, 2, 3, 4, 5, 6])
    expect(window.map((fill) => fill.time)).toEqual([BASE, BASE, BASE, BASE + 1000, BASE + 1000, BASE + 1000])
    expect(new Set(window.map((fill) => fill.oid)).size).toBe(2)
  })

  test("a window holds both ends, and `userFills` and a window answer at most 2000", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER).addFillRun({ count: 2500, from: BASE, stepMs: 1000 })
    const answer = async (body: object) => (await ask(fake, { user: USER, ...body })).json as Fill[]
    const newest = await answer({ type: "userFills" })
    const window = await answer({ type: "userFillsByTime", startTime: BASE, endTime: EVER })
    const edge = await answer({ type: "userFillsByTime", startTime: BASE + 1000, endTime: BASE + 3000 })

    expect(newest).toHaveLength(FAKE_FILLS_CAP)
    expect(newest[0]?.tid).toBe(2500)
    expect(window).toHaveLength(FAKE_FILLS_CAP)
    expect(window[0]?.tid).toBe(1)
    expect(edge.map((fill) => fill.tid)).toEqual([2, 3, 4])
  })

  test("only the newest 10000 are served: a window older than them is empty, like one with no fills", async () => {
    const fake = new FakeVenue()
    fake.mainnet.account(USER).addFillRun({ count: FAKE_FILLS_KEPT + 100, from: BASE, stepMs: 1000 })
    const window = async (start: number, end: number) =>
      (await ask(fake, { type: "userFillsByTime", user: USER, startTime: start, endTime: end })).json as Fill[]

    expect(await window(BASE, BASE + 99 * 1000)).toEqual([])
    expect((await window(BASE, BASE + 100 * 1000)).map((fill) => fill.tid)).toEqual([101])
    expect(await window(BASE - 1000, BASE - 1)).toEqual([])
  })

  test("`aggregateByTime` merges the fills of one order at one time and leaves the others", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .account(USER)
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "0.4", time: BASE, oid: 5, fee: "0.01" })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "0.6", time: BASE, oid: 5, fee: "-0.03" })
      .addFill({ coin: "BTC", side: "B", price: "100.0", size: "0.5", time: BASE, oid: 6 })
    const body = { type: "userFillsByTime", user: USER, startTime: BASE, endTime: BASE }
    const merged = (await ask(fake, { ...body, aggregateByTime: true })).json as Fill[]
    const plain = (await ask(fake, { ...body, aggregateByTime: false })).json as Fill[]

    expect(merged.map((fill) => [fill.sz, fill.fee])).toEqual([
      ["1.0", "-0.02"],
      ["0.5", "0.01"],
    ])
    expect(plain).toHaveLength(3)
  })

  test("a fill carries what the venue lists, and what is only sometimes there only when given", async () => {
    const fake = new FakeVenue()
    fake.mainnet
      .account(USER)
      .addFill({ coin: "BTC", side: "A", price: "1.0", size: "2.0", time: BASE })
      .addFill({
        coin: "BTC",
        side: "A",
        price: "1.0",
        size: "2.0",
        time: BASE + 1,
        builderFee: "0.1",
        liquidation: { markPx: "1.5", method: "market" },
        twapId: 4,
        cloid: null,
      })
    const [rich, plain] = (await ask(fake, { type: "userFills", user: USER })).json as Record<string, unknown>[]

    expect(rich).toMatchObject({ builderFee: "0.1", liquidation: { method: "market" }, twapId: 4, cloid: null })
    expect(plain).toMatchObject({ side: "A", dir: "Sell", crossed: true, feeToken: "USDC", closedPnl: "0.0" })
    for (const key of ["builderFee", "liquidation", "twapId", "cloid"]) expect(plain).not.toHaveProperty(key)
  })

  test("a request the venue would not read is 422: a missing or mistyped time, a flag that is no boolean", async () => {
    const fake = new FakeVenue()
    const bodies: object[] = [
      { type: "userFillsByTime", user: USER, startTime: 0 },
      { type: "userFillsByTime", user: USER, startTime: "0", endTime: 1 },
      { type: "userFillsByTime", user: USER, startTime: 0, endTime: 1, aggregateByTime: "yes" },
      { type: "userFills", user: USER, aggregateByTime: 1 },
      { type: "userFills", user: "nobody" },
    ]
    for (const body of bodies) expect((await ask(fake, body)).status).toBe(422)
  })
})

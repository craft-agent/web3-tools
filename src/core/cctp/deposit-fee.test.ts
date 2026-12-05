import { describe, expect, test } from "bun:test"
import { isToolError } from "../errors"
import { circleFeeOf, readDepositFee } from "./deposit-fee"
import { FakeCircle, FAKE_FEE_ROWS } from "./testing.circle"

/** The options of a client that reaches `circle` and no key. */
const optionsOf = (circle: FakeCircle) => ({ fetch: circle.fetch, env: {} })

async function failureOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error("expected a failure")
}

describe("circleFeeOf", () => {
  test("is the rate's share of the amount plus the forwarding fee", () => {
    expect(circleFeeOf(10_000_000n, "1", 200_000n)).toBe(201_000n)
    expect(circleFeeOf(10_000_000n, "0", 200_000n)).toBe(200_000n)
  })

  test("takes a fractional rate exactly: 1.3 basis points of 10 USDC is 1300 units", () => {
    expect(circleFeeOf(10_000_000n, "1.3", 200_000n)).toBe(201_300n)
    expect(circleFeeOf(10_000_000n, "1.30", 200_000n)).toBe(201_300n)
    expect(circleFeeOf(10_000_000n, "0.0000000000000001", 0n)).toBe(1n)
  })

  test("rounds the share up, and only when there is something to round", () => {
    expect(circleFeeOf(12_345_678n, "1.3", 0n)).toBe(1605n)
    expect(circleFeeOf(20_000n, "0.5", 0n)).toBe(1n)
    expect(circleFeeOf(20_001n, "0.5", 0n)).toBe(2n)
    expect(circleFeeOf(1n, "1", 0n)).toBe(1n)
  })

  test("holds a share a double could not: the amount and the rate stay exact", () => {
    const amount = 10n ** 30n + 1n
    expect(circleFeeOf(amount, "1.3", 7n)).toBe(13n * 10n ** 25n + 1n + 7n)
  })

  test("refuses a rate that is no plain decimal, naming Circle and no address", () => {
    for (const rate of ["", "abc", "-1", "1e-7", "1.", ".5", "1,5", "1".repeat(12)]) {
      try {
        circleFeeOf(1_000n, rate, 0n)
        throw new Error(`expected "${rate}" to be refused`)
      } catch (error) {
        expect(isToolError(error) && error.code, rate).toBe("upstream_error")
        expect((error as Error).message).toBe("Circle answered an unexpected fee rate.")
      }
    }
  })
})

describe("readDepositFee", () => {
  test("asks Circle for a fast transfer to HyperEVM's domain with the forwarding and the deposit to HyperCore, on the network's host", async () => {
    const circle = new FakeCircle()

    expect(await readDepositFee("testnet", 6, 10_000_000n, optionsOf(circle))).toBe(201_000n)
    expect(await readDepositFee("mainnet", 3, 10_000_000n, optionsOf(circle))).toBe(201_000n)

    expect(circle.requests.map(({ method, host, path, query }) => [method, host, path, query])).toEqual([
      ["GET", "iris-api-sandbox.circle.com", "/v2/burn/USDC/fees/6/19", { forward: "true", hyperCoreDeposit: "true" }],
      ["GET", "iris-api.circle.com", "/v2/burn/USDC/fees/3/19", { forward: "true", hyperCoreDeposit: "true" }],
    ])
  })

  test("takes the row of finality 1000 whatever its place, and its medium forwarding fee", async () => {
    const circle = new FakeCircle()
    circle.rows = [...FAKE_FEE_ROWS].reverse()
    circle.quote("1.3", 175_000)
    expect(await readDepositFee("testnet", 6, 10_000_000n, optionsOf(circle))).toBe(176_300n)
    circle.rows = [
      { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 1, med: 2, high: 3 } },
      { finalityThreshold: 1000, minimumFee: "1.3", forwardFee: { low: 1, med: 100_000, high: 300_000 }, extra: true },
    ]
    expect(await readDepositFee("testnet", 6, 10_000_000n, optionsOf(circle))).toBe(101_300n)
  })

  test("a quote with no row of finality 1000 is upstream_error naming Circle", async () => {
    const circle = new FakeCircle()
    circle.rows = FAKE_FEE_ROWS.filter((row) => row.finalityThreshold !== 1000)
    const error = await failureOf(readDepositFee("testnet", 6, 10_000_000n, optionsOf(circle)))
    expect(isToolError(error) && error.code).toBe("upstream_error")
    expect(error.message).toContain("Circle")
    expect(error.message).toContain("fast transfer")
    circle.rows = []
    expect(isToolError(await failureOf(readDepositFee("testnet", 6, 1n, optionsOf(circle))))).toBe(true)
  })

  test("a quote of the wrong shape is upstream_error naming Circle, never a fee of 0", async () => {
    const wrong: unknown[] = [
      { rows: [] },
      "text",
      [{ finalityThreshold: 1000 }],
      [{ finalityThreshold: 1000, minimumFee: 1 }],
      [{ finalityThreshold: 1000, minimumFee: 1, forwardFee: { med: "200000" } }],
      [{ finalityThreshold: 1000, minimumFee: 1, forwardFee: { med: 1.5 } }],
      [{ finalityThreshold: 1000, minimumFee: 1, forwardFee: { med: -1 } }],
      [{ finalityThreshold: 1000, minimumFee: "fast", forwardFee: { med: 1 } }],
      [{ finalityThreshold: 1000, minimumFee: null, forwardFee: { med: 1 } }],
      [null],
    ]
    for (const rows of wrong) {
      const circle = new FakeCircle()
      circle.rows = rows
      const error = await failureOf(readDepositFee("testnet", 6, 10_000_000n, optionsOf(circle)))
      expect(isToolError(error) && error.code, JSON.stringify(rows)).toBe("upstream_error")
      expect(error.message).toContain("Circle")
    }
  })

  test("a failing service is thrown as the client throws it: Circle named, no address, and 429 is rate_limited", async () => {
    const circle = new FakeCircle()
    circle.failure = { status: 500 }
    const down = await failureOf(readDepositFee("mainnet", 6, 1n, optionsOf(circle)))
    expect(isToolError(down) && down.code).toBe("upstream_error")
    expect(down.message).toContain("Circle")
    expect(down.message).not.toMatch(/https?:|circle\.com|iris/i)
    circle.failure = { status: 429, headers: { "retry-after": "3" } }
    const limited = await failureOf(readDepositFee("mainnet", 6, 1n, optionsOf(circle)))
    expect(isToolError(limited) && limited.code).toBe("rate_limited")
    expect(limited.message).toContain("Circle")
  })
})

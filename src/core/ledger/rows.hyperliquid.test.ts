import { describe, expect, test } from "bun:test"
import { checkSendsPerHour } from "./limit"
import { parseLedger, sameIdentifier, sentSince } from "./rows"
import { fileOf, hashOf, row, SENDER, T0 } from "./testing"

const PATH = "/state/ledger/ledger.jsonl"
const NOW = Date.parse(T0)

/** A venue's row: the digest that was signed as its hash, the network's key as its chain, a millisecond nonce. */
function venueRow(overrides: Parameters<typeof row>[0] = {}): ReturnType<typeof row> {
  return row({ family: "hyperliquid", chain: "testnet", nonce: "1780315200000", hash: hashOf(0xabc), ...overrides })
}

describe("a venue's row", () => {
  test("round-trips through the file as written, with every outcome it uses", () => {
    const written = venueRow({ kind: "cancel", amount: "0" })
    const settled = { ...written, outcome: "confirmed", updated_at: "2026-01-01T00:00:01.000Z" } as const
    expect(parseLedger(fileOf(written, settled), PATH).rows).toEqual([settled])
    expect(parseLedger(fileOf(venueRow({ outcome: "rejected" })), PATH).rows).toHaveLength(1)
  })

  test("takes a 0x hash of 64 hex digits and nothing else", () => {
    for (const hash of ["0xabc", "5".repeat(88), `0x${"g".repeat(64)}`, hashOf(1).slice(2)]) {
      expect(() => parseLedger(fileOf(venueRow({ hash })), PATH)).toThrow("a line 1")
    }
    const upper = `0x${"AB".repeat(32)}`
    expect(parseLedger(fileOf(venueRow({ hash: upper })), PATH).rows[0]?.hash).toBe(upper)
  })

  test("lines of the other families written before it still parse", () => {
    const evm = row({ id: "aaaaaaaaaaaaaaaa", hash: hashOf(1) })
    const solana = row({ id: "bbbbbbbbbbbbbbbb", family: "solana", chain: "solana", hash: "5".repeat(88), nonce: null })
    const text = fileOf(evm, solana, venueRow({ id: "cccccccccccccccc" }))
    expect(parseLedger(text, PATH).rows.map((entry) => entry.family)).toEqual(["evm", "solana", "hyperliquid"])
  })

  test("its hash and its sender ignore case, as EVM ones do; Solana's do not", () => {
    expect(sameIdentifier("hyperliquid", "0xAbC", "0xabc")).toBe(true)
    expect(sameIdentifier("evm", "0xAbC", "0xabc")).toBe(true)
    expect(sameIdentifier("solana", "AbC", "abc")).toBe(false)
  })

  test("does not count as a send for sends_per_hour, whatever its outcome", () => {
    const rows = [
      row({ id: "a".repeat(16), hash: hashOf(1) }),
      ...(["unknown", "pending", "confirmed", "failed"] as const).map((outcome, index) =>
        venueRow({ id: `${index + 1}`.repeat(16), hash: hashOf(0x10 + index), outcome }),
      ),
    ]
    expect(sentSince(rows, NOW).map((entry) => entry.family)).toEqual(["evm"])
    expect(() => checkSendsPerHour({ rows }, 2, NOW)).not.toThrow()
    expect(() => checkSendsPerHour({ rows }, 1, NOW)).toThrow("limit of 1")
  })

  test("counts a withdrawal and a send, whatever the outcome that is not a refusal, and no other action of the venue", () => {
    const kinds = ["order", "cancel", "reduce", "modify", "leverage", "margin", "transfer", "withdraw", "send"]
    const rows = kinds.map((kind, index) =>
      venueRow({ id: `${index + 1}`.repeat(16), hash: hashOf(0x20 + index), kind }),
    )
    expect(sentSince(rows, NOW).map((entry) => entry.kind)).toEqual(["withdraw", "send"])
    const outcomes = (["unknown", "pending", "confirmed", "failed", "rejected"] as const).map((outcome, index) =>
      venueRow({ id: `${index + 1}`.repeat(16), hash: hashOf(0x40 + index), kind: "withdraw", outcome }),
    )
    expect(sentSince(outcomes, NOW).map((entry) => entry.outcome)).toEqual([
      "unknown",
      "pending",
      "confirmed",
      "failed",
    ])
  })

  test("a withdrawal and a send are held to the cap beside the other families' sends, a transfer or an order is not", () => {
    const evm = row({ id: "a".repeat(16), hash: hashOf(1) })
    const withdraw = venueRow({ id: "b".repeat(16), hash: hashOf(2), kind: "withdraw" })
    const transfer = venueRow({ id: "c".repeat(16), hash: hashOf(3), kind: "transfer" })
    const order = venueRow({ id: "d".repeat(16), hash: hashOf(4), kind: "order" })
    expect(() => checkSendsPerHour({ rows: [evm, transfer, order] }, 2, NOW)).not.toThrow()
    expect(() => checkSendsPerHour({ rows: [evm, withdraw, transfer, order] }, 2, NOW)).toThrow("2 sends")
  })

  test("a later line may not change its network, its sender or its nonce", () => {
    for (const change of [{ chain: "mainnet" }, { sender: SENDER.replace("1", "3") }, { nonce: "1780315200001" }]) {
      expect(() => parseLedger(fileOf(venueRow(), venueRow({ ...change, outcome: "confirmed" })), PATH)).toThrow(
        "a line 2",
      )
    }
  })
})

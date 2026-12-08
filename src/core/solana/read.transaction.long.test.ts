import { beforeEach, describe, expect, test } from "bun:test"
import { idlCache } from "./idl.cache"
import { patternBytes } from "./base58.fixtures"
import { instruction, landedOf, landedTransaction, PAYER, signatureText } from "./read.transaction.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

const PROGRAM = testAddress(40)

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
  idlCache.clear()
})

describe("a transaction whose instruction data is longer than the base58 codec decodes", () => {
  test("reads a version 1 transaction with 3500 bytes of data in an instruction of an unknown program", async () => {
    const signature = signatureText(61)
    cluster.addTransaction(
      landedTransaction({
        signature,
        version: "1",
        keys: [PAYER, PROGRAM],
        readonlyUnsigned: 1,
        instructions: [instruction(1, [0], patternBytes(3500))],
      }),
    )

    const { instructions, not_read } = await landedOf(cluster, signature)

    expect(instructions?.[0]).toMatchObject({ source: "unknown", data_bytes: 3500 })
    expect(not_read.filter((line) => line.includes("base58"))).toEqual([])
  })

  test("reads a legacy transaction whose inner instruction holds 5000 bytes of data", async () => {
    const signature = signatureText(62)
    cluster.addTransaction(
      landedTransaction({
        signature,
        keys: [PAYER, PROGRAM],
        readonlyUnsigned: 1,
        instructions: [instruction(1, [0])],
        meta: { innerInstructions: [{ index: 0, instructions: [instruction(1, [0], patternBytes(5000))] }] },
      }),
    )

    const { instructions, not_read } = await landedOf(cluster, signature)

    expect(instructions?.[0]?.inner_instructions?.[0]).toMatchObject({ source: "unknown", data_bytes: 5000 })
    expect(not_read.filter((line) => line.includes("base58"))).toEqual([])
  })
})

import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { RpcRefusal } from "../rpc/client"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"
import { addMultisig } from "./testing.cluster.accounts"

const OWNER = testAddress(1)
const MINT = testAddress(2)
const OTHER_MINT = testAddress(3)

let cluster: FakeSolanaCluster

/** The refusal a call ended in; fails the test when it answered or ended otherwise. */
async function refusalOf(call: Promise<unknown>): Promise<RpcRefusal> {
  const outcome = await call.then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(outcome).toBeInstanceOf(RpcRefusal)
  return outcome as RpcRefusal
}

beforeEach(() => {
  cluster = new FakeSolanaCluster().addMint(MINT).addMint(OTHER_MINT)
})

describe("getMultipleAccounts in the fake", () => {
  test("answers each address in order at the cluster's slot, null for a missing one, as jsonParsed or base64", async () => {
    cluster.setBalance(OWNER, 9n)
    const client = cluster.client()

    const parsed = await client.call<{ context: { slot: number }; value: unknown[] }>("getMultipleAccounts", [
      [MINT, testAddress(9), OWNER],
      { encoding: "jsonParsed" },
    ])
    const raw = await client.call<{ value: { data: unknown }[] }>("getMultipleAccounts", [
      [MINT],
      { encoding: "base64" },
    ])

    expect(parsed.context.slot).toBe(Number(cluster.slot))
    expect(parsed.value[1]).toBeNull()
    expect(parsed.value[0]).toMatchObject({ data: { parsed: { type: "mint" } } })
    expect(parsed.value[2]).toMatchObject({ lamports: 9, owner: SOLANA_PROGRAMS.systemProgram })
    expect(raw.value[0]?.data).toEqual([expect.any(String), "base64"])
  })

  test("takes 100 addresses at most, as a node does", async () => {
    const addresses = Array.from({ length: 101 }, (_, index) => testAddress(100 + index))
    const refusal = await refusalOf(cluster.client().call("getMultipleAccounts", [addresses, { encoding: "base64" }]))

    expect(refusal.rpc.code).toBe(-32602)
  })
})

describe("getTokenAccountsByOwner in the fake", () => {
  test("lists the owner's token accounts of a program or of a mint, with their pubkey", async () => {
    const first = cluster.addAssociatedTokenAccount(OWNER, MINT, { amount: 5n })
    const second = cluster.addAssociatedTokenAccount(OWNER, OTHER_MINT)
    cluster.addAssociatedTokenAccount(testAddress(4), MINT)
    const client = cluster.client()
    const config = { encoding: "jsonParsed" }

    const byProgram = await client.call<{ value: { pubkey: string }[] }>("getTokenAccountsByOwner", [
      OWNER,
      { programId: SOLANA_PROGRAMS.tokenProgram },
      config,
    ])
    const byMint = await client.call<{ value: { pubkey: string; account: unknown }[] }>("getTokenAccountsByOwner", [
      OWNER,
      { mint: OTHER_MINT },
      config,
    ])

    expect(byProgram.value.map((entry) => entry.pubkey)).toEqual([first, second])
    expect(byMint.value.map((entry) => entry.pubkey)).toEqual([second])
    expect(byMint.value[0]?.account).toMatchObject({ data: { parsed: { type: "account" } } })
  })
})

describe("getTokenLargestAccounts in the fake", () => {
  test("lists the mint's accounts that hold something, the largest first, at most 20, and refuses a non-mint", async () => {
    for (let index = 0; index < 22; index++) {
      cluster.addAssociatedTokenAccount(testAddress(500 + index), MINT, { amount: BigInt(index) })
    }
    const empty = cluster.addAssociatedTokenAccount(OWNER, MINT)
    const client = cluster.client()

    const answer = await client.call<{ context: { slot: number }; value: { address: string; amount: string }[] }>(
      "getTokenLargestAccounts",
      [MINT, { commitment: "confirmed" }],
    )
    const refusal = await refusalOf(client.call("getTokenLargestAccounts", [OWNER]))

    expect(answer.context.slot).toBe(Number(cluster.slot))
    expect(answer.value.map(({ amount }) => amount)).toEqual(
      Array.from({ length: 20 }, (_, index) => String(21 - index)),
    )
    expect(answer.value.map(({ address }) => address)).not.toContain(empty)
    expect(answer.value[0]).toMatchObject({ decimals: 6, uiAmountString: "0.000021" })
    expect(refusal.rpc.code).toBe(-32602)
  })

  test("a request for a slot beyond the cluster's is refused, and an injected answer replaces it", async () => {
    const client = cluster.client()
    const params = [MINT, { minContextSlot: Number(cluster.slot) + 1 }]
    expect((await refusalOf(client.call("getTokenLargestAccounts", params))).rpc.code).toBe(-32016)

    cluster.inject("getTokenLargestAccounts", { error: { code: -32601, message: "Method not found" } })
    expect((await refusalOf(client.call("getTokenLargestAccounts", [MINT]))).rpc.code).toBe(-32601)
  })
})

describe("getEpochInfo in the fake", () => {
  test("answers the settable epoch with no context, as a node does", async () => {
    cluster.epoch = 42n
    const answer = await cluster.client().call<Record<string, unknown>>("getEpochInfo", [{ commitment: "confirmed" }])

    expect(answer).toMatchObject({ epoch: 42, absoluteSlot: Number(cluster.slot), slotsInEpoch: 432_000 })
    expect(answer).not.toHaveProperty("context")
    expect(new FakeSolanaCluster("solana", { epoch: 7n }).epoch).toBe(7n)
  })
})

describe("an SPL multisig in the fake", () => {
  test("shows its threshold and signers as a node's jsonParsed does", async () => {
    const signers = [testAddress(5), testAddress(6)]
    addMultisig(cluster, testAddress(7), { signers, required: 2 })

    const { value } = await cluster
      .client()
      .call<{ value: unknown[] }>("getMultipleAccounts", [[testAddress(7)], { encoding: "jsonParsed" }])

    expect(value[0]).toMatchObject({
      owner: SOLANA_PROGRAMS.tokenProgram,
      data: {
        program: "spl-token",
        parsed: { type: "multisig", info: { isInitialized: true, numRequiredSigners: 2, numValidSigners: 2, signers } },
      },
    })
  })
})

describe("the slot in the fake", () => {
  test("getSlot answers the cluster's slot, and a request for a slot beyond it is refused with -32016", async () => {
    const client = cluster.client()
    expect(await client.call("getSlot")).toBe(Number(cluster.slot))

    for (const [method, params] of [
      ["getBalance", [OWNER, { minContextSlot: Number(cluster.slot) + 1 }]],
      ["getAccountInfo", [OWNER, { encoding: "base64", minContextSlot: Number(cluster.slot) + 1 }]],
      ["getMultipleAccounts", [[OWNER], { encoding: "base64", minContextSlot: Number(cluster.slot) + 1 }]],
      ["getTokenAccountsByOwner", [OWNER, { programId: SOLANA_PROGRAMS.tokenProgram }, { minContextSlot: 1e9 }]],
      ["getSlot", [{ minContextSlot: Number(cluster.slot) + 1 }]],
    ] as const) {
      const refusal = await refusalOf(client.call(method, params))
      expect(refusal.rpc).toMatchObject({ code: -32016, message: "Minimum context slot has not been reached" })
    }

    expect(await client.call("getBalance", [OWNER, { minContextSlot: Number(cluster.slot) }])).toMatchObject({
      value: 0,
    })
  })

  test("onRequest runs before each request is answered, so a test can move the slot between two", async () => {
    const seen: string[] = []
    cluster.onRequest = (request) => {
      seen.push(request.method)
      cluster.advance(1)
    }

    expect(await cluster.client().call("getSlot")).toBe(Number(cluster.slot))
    expect(seen).toEqual(["getSlot"])
    expect(cluster.slot).toBe(2001n)
  })
})

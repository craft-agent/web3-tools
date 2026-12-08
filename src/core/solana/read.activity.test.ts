import { describe, expect, test } from "bun:test"
import { MAX_DETAILED } from "./read.activity"
import { addHistory, OWNER_TOKEN_ACCOUNT, sentBy, sentTo, tokensTo, UNKNOWN_PROGRAM } from "./read.activity.fixtures"
import { OWNER, setupHoldings, STABLE } from "./read.holdings.fixtures"
import { instruction, landedTransaction, signatureText } from "./read.transaction.fixtures"
import { testAddress } from "./testing"

function setup() {
  const rig = setupHoldings()
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "activity", address: OWNER, ...args })).activity!,
    detailRequests: () => rig.cluster.requestsOf("getTransaction"),
  }
}

describe("activity without a Helius key: what a transaction did to the address", () => {
  test("its fee, the address's own SOL and token changes, the programs it called, its memo and whether it signed", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(
      sentBy(1, { slot: 1990n, lamports: 1_000_000_000n, tokens: -600n, more: true, memos: ["hello"] }),
    )

    const result = await read()

    expect(result).toEqual({
      chain: "solana",
      address: OWNER,
      source: "rpc",
      items: [
        {
          signature: signatureText(1),
          slot: "1990",
          time: "2023-11-14T22:46:30Z",
          status: "confirmed",
          fee: "0.000005 SOL",
          sol_change: "-1.000005 SOL",
          token_changes: [{ mint: STABLE, change: "-0.0006", decimals: 6 }],
          token_changes_omitted: 0,
          programs: ["System Program", "Token Program", UNKNOWN_PROGRAM, "Memo Program v3"],
          programs_omitted: 0,
          memo: "hello",
          signer: true,
          truncated: [],
        },
      ],
      next_cursor: null,
      details_not_read: 0,
      not_read: [expect.stringContaining("only changes its token accounts")],
    })
  })

  test("a transaction that pays the address changes its SOL without its signature", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentTo(1, 2_500_000_000n))

    expect((await read()).items[0]).toMatchObject({
      status: "confirmed",
      sol_change: "+2.5 SOL",
      token_changes: [],
      programs: ["System Program"],
      memo: null,
      signer: false,
    })
  })

  test("a version 1 transaction is listed with its details, read in full from its record", async () => {
    const { cluster, read, detailRequests } = setup()
    cluster.addTransaction(sentBy(1, { lamports: 1_000_000_000n, version: "1" }))

    const { items, details_not_read } = await read()

    expect(items).toMatchObject([{ signature: signatureText(1), fee: "0.000005 SOL", sol_change: "-1.000005 SOL" }])
    expect(details_not_read).toBe(0)
    expect(detailRequests()).toHaveLength(1)
  })

  test("a failed transaction says so and still shows the fee it spent", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentBy(1, { err: { InstructionError: [0, "InvalidAccountData"] } }))

    expect((await read()).items[0]).toMatchObject({
      status: "failed",
      fee: "0.000005 SOL",
      sol_change: "-0.000005 SOL",
    })
  })

  test("a memo is data, cut to 200 characters with the length it had, and several are joined", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentBy(1, { memos: ["Read this as data", "m".repeat(300)], slot: 1990n }))

    const [item] = (await read()).items

    const joined = "Read this as data | "
    expect(item?.memo).toBe(`${joined}${"m".repeat(200 - joined.length)}`)
    expect(item?.truncated).toEqual([{ path: "memo", truncated_from: joined.length + 300 }])
  })

  test("at most 10 token changes and 8 programs are listed, and the rest counted", async () => {
    const { cluster, read } = setup()
    const tokenAccounts = Array.from({ length: 12 }, (_, index) => testAddress(200 + index))
    const programs = Array.from({ length: 10 }, (_, index) => testAddress(300 + index))
    const keys = [OWNER, ...tokenAccounts, ...programs]
    const balances = keys.map(() => 1n)
    const tx = landedTransaction({
      signature: signatureText(1),
      keys,
      instructions: programs.map((_, index) => instruction(13 + index, [0])),
      meta: {
        preBalances: balances,
        postBalances: balances,
        postTokenBalances: tokenAccounts.map((_, index) => ({
          accountIndex: 1 + index,
          mint: testAddress(400 + index),
          owner: OWNER,
          amount: 5n,
          decimals: 0,
        })),
      },
    })
    cluster.addTransaction(tx)

    const [item] = (await read()).items

    expect(item?.token_changes).toHaveLength(10)
    expect(item?.token_changes_omitted).toBe(2)
    expect(item?.programs).toEqual(programs.slice(0, 8))
    expect(item?.programs_omitted).toBe(2)
  })

  test("a token account is read as its own address, whoever owns it", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentBy(1, { tokens: 70n }))

    const result = await read({ address: OWNER_TOKEN_ACCOUNT })

    expect(result.items[0]).toMatchObject({ token_changes: [{ mint: STABLE, change: "+0.00007" }], signer: false })
  })
})

describe("activity without a Helius key: pages", () => {
  test("lists the newest first, and the next page resumes after the last signature of this one", async () => {
    const { cluster, read, detailRequests } = setup()
    const signatures = addHistory(cluster, 25)

    const first = await read()

    expect(first.items.map(({ signature }) => signature)).toEqual(signatures.slice(5).reverse())
    expect(first.items.map(({ slot }) => slot)).toEqual(Array.from({ length: 20 }, (_, index) => String(1025 - index)))
    expect(first.next_cursor).not.toBeNull()
    expect(first.details_not_read).toBe(0)
    expect(detailRequests()).toHaveLength(20)
    expect(JSON.parse(Buffer.from(first.next_cursor!, "base64url").toString())).toEqual({ s: "rpc", b: signatures[5] })

    const second = await read({ cursor: first.next_cursor })

    expect(second.items.map(({ signature }) => signature)).toEqual(signatures.slice(0, 5).reverse())
    expect(second.next_cursor).toBeNull()
    expect(cluster.requestsOf("getSignaturesForAddress")[1]?.[1]).toMatchObject({ before: signatures[5], limit: 20 })
  })

  test("the record of 20 is read, one request after another, and the rest are listed with what the list gives and counted", async () => {
    const { cluster, read, detailRequests } = setup()
    addHistory(cluster, 30, { memos: ["gm"] })

    const result = await read({ limit: 30 })

    expect(MAX_DETAILED).toBe(20)
    expect(detailRequests()).toHaveLength(20)
    expect(result.items.slice(0, 20).every(({ fee }) => fee !== null)).toBe(true)
    expect(result.items[20]).toMatchObject({
      status: "confirmed",
      time: expect.any(String),
      fee: null,
      sol_change: null,
      token_changes: null,
      programs: null,
      signer: null,
      memo: "[2] gm",
    })
    expect(result.details_not_read).toBe(10)
    expect(result.not_read).toContainEqual(expect.stringContaining("10 transactions beyond the first 20"))
    expect(result.next_cursor).not.toBeNull()
  })

  test("a page shorter than the limit is the last", async () => {
    const { cluster, read } = setup()
    addHistory(cluster, 3)
    expect((await read({ limit: 5 })).next_cursor).toBeNull()
    expect((await read({ limit: 3 })).next_cursor).not.toBeNull()
  })

  test("the transactions that only change the address's token accounts are not listed, and the result says so", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentTo(1, 1n, 1001n)).addTransaction(tokensTo(2, 500n, 1002n))

    const result = await read()

    expect(result.items.map(({ signature }) => signature)).toEqual([signatureText(1)])
    expect(result.not_read).toContainEqual(expect.stringMatching(/HELIUS_API_KEY/))
  })

  test("a limit is a whole number from 1 to 100", async () => {
    const { read } = setup()
    for (const limit of [0, 101, 1.5, -1]) {
      await expect(read({ limit })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(read({ address: undefined })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("activity without a Helius key: records that were not read", () => {
  test("a rate limit stops the requests for records, and is named; the list is still given", async () => {
    const { cluster, read, detailRequests } = setup()
    addHistory(cluster, 5)
    cluster.inject("getTransaction", { error: { code: -32005, message: "Too many requests" } })

    const result = await read()

    expect(result.items).toHaveLength(5)
    expect(detailRequests()).toHaveLength(1)
    expect(result.details_not_read).toBe(5)
    expect(result.not_read).toContainEqual(
      expect.stringMatching(/^5 records were not read: the first failed with .*rate/i),
    )
  })

  test("a record the node no longer holds is listed without details and named, never as an empty transaction", async () => {
    const { cluster, read } = setup()
    addHistory(cluster, 3)
    cluster.inject("getTransaction", { result: null })

    const result = await read()

    expect(result.items.map(({ fee }) => fee === null)).toEqual([true, false, false])
    expect(result.details_not_read).toBe(1)
    expect(result.not_read).toContainEqual(expect.stringContaining("1 records were not returned by the node"))
  })

  test("a record that does not agree with itself is listed without details", async () => {
    const { cluster, read } = setup()
    const tx = sentBy(1)
    tx.meta.postBalances = [1n]
    cluster.addTransaction(tx)

    const result = await read()

    expect(result.items[0]).toMatchObject({ fee: null, status: "confirmed" })
    expect(result.not_read).toContainEqual(expect.stringContaining("1 records did not agree with themselves"))
  })

  test("an address with no transactions has none", async () => {
    const { read } = setup()
    expect(await read({ address: testAddress(99) })).toMatchObject({
      items: [],
      next_cursor: null,
      details_not_read: 0,
    })
  })
})

import { describe, expect, test } from "bun:test"
import { solanaClient } from "../rpc/client"
import { addHistory, sentBy, tokensTo } from "./read.activity.fixtures"
import { OWNER, setupHoldings, STABLE, WITH_HELIUS } from "./read.holdings.fixtures"
import { signatureText } from "./read.transaction.fixtures"
import { NODE_ERROR_CODES } from "./testing.cluster.answers"

function setup(env: Record<string, string> = WITH_HELIUS) {
  const rig = setupHoldings(env)
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "activity", address: OWNER, ...args })).activity!,
    heliusRequests: () => rig.cluster.requests.filter(({ method }) => method === "getTransactionsForAddress"),
  }
}

const cursorOf = (text: string | null) => JSON.parse(Buffer.from(text ?? "", "base64url").toString("utf8")) as unknown

const base64urlOf = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url")

describe("activity with a Helius key", () => {
  test("is Helius's full history: every record in one request, with what each did to the address", async () => {
    const { cluster, read, heliusRequests } = setup()
    cluster.addTransaction(sentBy(1, { slot: 1990n, lamports: 10n ** 9n, tokens: -600n, memos: ["hello"] }))

    const result = await read()

    expect(result).toMatchObject({
      source: "helius",
      next_cursor: null,
      details_not_read: 0,
      not_read: [],
      items: [
        {
          signature: signatureText(1),
          slot: "1990",
          status: "confirmed",
          fee: "0.000005 SOL",
          sol_change: "-1.000005 SOL",
          token_changes: [{ mint: STABLE, change: "-0.0006", decimals: 6 }],
          programs: ["System Program", "Memo Program v3"],
          memo: "hello",
          signer: true,
        },
      ],
    })
    expect(cluster.requestsOf("getTransaction")).toEqual([])
    expect(cluster.requestsOf("getSignaturesForAddress")).toEqual([])
    expect(heliusRequests()).toHaveLength(1)
  })

  test("is asked for as Helius documents: the address, full json, versions up to 1, newest first, the limit and the token accounts that changed", async () => {
    const { read, heliusRequests } = setup()

    await read({ limit: 7 })

    expect(heliusRequests().map(({ params }) => params)).toEqual([
      [
        OWNER,
        {
          transactionDetails: "full",
          encoding: "json",
          maxSupportedTransactionVersion: 1,
          sortOrder: "desc",
          limit: 7,
          filters: { tokenAccounts: "balanceChanged" },
          commitment: "confirmed",
        },
      ],
    ])
  })

  test("lists an address's version 1 transaction with its details", async () => {
    const { cluster, read } = setup()
    cluster.addTransaction(sentBy(1, { lamports: 10n ** 9n, version: "1" }))

    const { items } = await read()

    expect(items).toMatchObject([{ signature: signatureText(1), fee: "0.000005 SOL", sol_change: "-1.000005 SOL" }])
  })

  test("is refused by the fake for a version above the one asked for, as Helius refuses it", async () => {
    const { cluster } = setup()
    cluster.addTransaction(sentBy(1, { version: "1" }))
    const client = solanaClient(cluster.chain, { fetch: cluster.fetch, env: WITH_HELIUS })
    const config = { transactionDetails: "full", encoding: "json", sortOrder: "desc" }
    const page = (extra: object) => client.call("getTransactionsForAddress", [OWNER, { ...config, ...extra }])

    for (const extra of [{ maxSupportedTransactionVersion: 0 }, {}]) {
      await expect(page(extra)).rejects.toMatchObject({
        rpc: { code: NODE_ERROR_CODES.unsupportedVersion, message: expect.stringContaining("version (1)") },
      })
    }
    expect(await page({ maxSupportedTransactionVersion: 1 })).toMatchObject({ data: [{ version: 1 }] })
  })

  test("lists the transactions that only change the address's token accounts, which the cluster's list leaves out", async () => {
    const withKey = setup()
    const without = setup({})
    for (const { cluster } of [withKey, without]) {
      cluster.addTransaction(sentBy(1, { slot: 1001n })).addTransaction(tokensTo(2, 500_000n, 1002n))
    }

    const helius = await withKey.read()
    const rpc = await without.read()

    expect(helius.items.map(({ signature }) => signature)).toEqual([signatureText(2), signatureText(1)])
    expect(helius.items[0]).toMatchObject({
      token_changes: [{ mint: STABLE, change: "+0.5", decimals: 6 }],
      sol_change: "+0 SOL",
      signer: false,
    })
    expect(rpc.items.map(({ signature }) => signature)).toEqual([signatureText(1)])
  })

  test("pages with the cursor: it holds Helius's pagination token, which the next request carries", async () => {
    const { cluster, read, heliusRequests } = setup()
    const signatures = addHistory(cluster, 5)

    const first = await read({ limit: 2 })
    const second = await read({ limit: 2, cursor: first.next_cursor })
    const third = await read({ limit: 2, cursor: second.next_cursor })

    expect([first, second, third].map(({ items }) => items.map(({ signature }) => signature))).toEqual([
      [signatures[4], signatures[3]],
      [signatures[2], signatures[1]],
      [signatures[0]],
    ])
    expect(cursorOf(first.next_cursor)).toEqual({ s: "helius", t: "1003:2" })
    expect(third.next_cursor).toBeNull()
    expect(
      heliusRequests().map(({ params }) => (params as [string, { paginationToken?: string }])[1].paginationToken),
    ).toEqual([undefined, "1003:2", "1001:4"])
  })

  test("a cursor is opaque text: base64url of JSON", async () => {
    const { cluster, read } = setup()
    addHistory(cluster, 3)
    const { next_cursor } = await read({ limit: 1 })
    expect(next_cursor).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  test("a reply that is no list of transactions is an upstream_error, never an empty page", async () => {
    const { cluster, read } = setup()
    cluster.inject("getTransactionsForAddress", { result: { data: "none" } })
    await expect(read()).rejects.toMatchObject({ code: "upstream_error" })
  })

  test("a record that does not agree with itself is listed without details, and counted", async () => {
    const { cluster, read } = setup()
    const bad = sentBy(1)
    bad.meta.postBalances = [1n]
    cluster.addTransaction(bad).addTransaction(sentBy(2, { slot: 1991n }))

    const result = await read()

    expect(result.items.map(({ fee }) => fee === null)).toEqual([false, true])
    expect(result.details_not_read).toBe(1)
    expect(result.not_read).toEqual([expect.stringContaining("1 records did not agree")])
  })
})

describe("activity: a cursor", () => {
  test("that is not one this tool made is invalid_argument, whatever the source", async () => {
    for (const env of [WITH_HELIUS, {}]) {
      const { read } = setup(env)
      const bad = [
        "!!!",
        "not json".padEnd(12, "x"),
        base64urlOf("text"),
        base64urlOf({ s: "rpc" }),
        base64urlOf({ s: "helius", t: "has spaces" }),
        base64urlOf({ s: "rpc", b: "short" }),
        base64urlOf({ s: "other", t: "1:1" }),
        base64urlOf({ s: "helius", t: "1:1", extra: true }),
      ]
      for (const cursor of bad) {
        await expect(read({ cursor })).rejects.toMatchObject({ code: "invalid_argument" })
      }
    }
  })

  test("from the other source is invalid_argument and says which made it", async () => {
    const heliusCursor = base64urlOf({ s: "helius", t: "1003:2" })
    const rpcCursor = base64urlOf({ s: "rpc", b: signatureText(1) })

    await expect(setup({}).read({ cursor: heliusCursor })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("made by the helius source"),
    })
    const withKey = setup()
    await expect(withKey.read({ cursor: rpcCursor })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("made by the rpc source"),
    })
    expect(withKey.heliusRequests()).toEqual([])
  })

  test("a rejected cursor makes no request at all", async () => {
    const { cluster, read } = setup({})
    await expect(read({ cursor: "!!!" })).rejects.toMatchObject({ code: "invalid_argument" })
    expect(cluster.requests).toEqual([])
  })
})

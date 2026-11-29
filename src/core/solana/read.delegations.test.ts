import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { associatedTokenAddress } from "./address"
import { DELEGATE, fund, MEME, OWNER, setupHoldings, STABLE } from "./read.holdings.fixtures"
import { MAX_DELEGATIONS } from "./read.delegations.schema"
import { testAddress } from "./testing"

function setup() {
  const rig = setupHoldings()
  fund(rig.cluster)
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "delegations", owner: OWNER, ...args })).delegations!,
  }
}

describe("delegations", () => {
  test("the token accounts with a delegate: what it may move, the balance, the state and the label", async () => {
    const { cluster, read } = setup()
    const account = associatedTokenAddress(OWNER, STABLE, SOLANA_PROGRAMS.tokenProgram)
    cluster.addAssociatedTokenAccount(OWNER, STABLE, {
      amount: 1_000_000_000n,
      delegate: DELEGATE,
      delegatedAmount: 250_500_000n,
    })

    expect(await read()).toEqual({
      chain: "solana",
      owner: OWNER,
      slot: { slot: "2000", slots: null },
      items: [
        {
          account,
          mint: STABLE,
          label: { name: "Stable Dollar", symbol: "USDS", source: "metaplex" },
          delegate: DELEGATE,
          delegated: { raw: "250500000", formatted: "250.5" },
          balance: { raw: "1000000000", formatted: "1000" },
          state: "initialized",
          associated: true,
        },
      ],
      omitted: 0,
      not_read: [expect.stringContaining("permanent delegate")],
    })
  })

  test("an account without a delegate is not listed, and an owner with none has none", async () => {
    const { read } = setup()
    expect((await read()).items).toEqual([])
    expect((await read({ owner: testAddress(61) })).items).toEqual([])
  })

  test("only the associated token account is marked, since web3_solana_revoke revokes no other; a second account of the mint is not", async () => {
    const { cluster, read } = setup()
    const extra = testAddress(62)
    cluster.addAssociatedTokenAccount(OWNER, STABLE, { amount: 5n, delegate: DELEGATE, delegatedAmount: 5n })
    cluster.addTokenAccount(extra, STABLE, OWNER, {
      amount: 7n,
      delegate: DELEGATE,
      delegatedAmount: 7n,
      state: "frozen",
    })

    const { items } = await read()

    expect(items.map(({ account, associated, state }) => [account, associated, state])).toEqual(
      [
        [associatedTokenAddress(OWNER, STABLE, SOLANA_PROGRAMS.tokenProgram), true, "initialized"],
        [extra, false, "frozen"],
      ].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    )
  })

  test("a Token-2022 account is associated under its own program, and the same address under the Token program is not", async () => {
    const { cluster, read } = setup()
    const t22 = testAddress(63)
    cluster.addMint(t22, { program: SOLANA_PROGRAMS.token2022Program, decimals: 3 })
    cluster.addAssociatedTokenAccount(OWNER, t22, { amount: 1_500n, delegate: DELEGATE, delegatedAmount: 1_000n })
    const wrong = associatedTokenAddress(OWNER, MEME, SOLANA_PROGRAMS.token2022Program)
    cluster.addTokenAccount(wrong, MEME, OWNER, { delegate: DELEGATE, delegatedAmount: 1n })

    const { items } = await read()

    expect(items.find(({ mint }) => mint === t22)).toMatchObject({
      associated: true,
      delegated: { formatted: "1" },
      balance: { formatted: "1.5" },
    })
    expect(items.find(({ mint }) => mint === MEME)).toMatchObject({ associated: false })
  })

  test("are ordered by mint, then account, and a mint nobody can read has no label and is named", async () => {
    const { cluster, read } = setup()
    const accounts = [testAddress(64), testAddress(65)]
    for (const account of accounts)
      cluster.addTokenAccount(account, STABLE, OWNER, { delegate: DELEGATE, delegatedAmount: 1n })
    const lost = testAddress(66)
    cluster.addTokenAccount(testAddress(67), lost, OWNER, { delegate: DELEGATE, delegatedAmount: 1n })
    cluster.addAssociatedTokenAccount(OWNER, MEME, { delegate: DELEGATE, delegatedAmount: 1n })

    const result = await read()

    const order = result.items.map(({ mint, account }) => `${mint}/${account}`)
    expect(order).toEqual([...order].sort())
    expect(result.items.find(({ mint }) => mint === lost)?.label).toEqual({ name: null, symbol: null, source: null })
    expect(result.not_read[0]).toContain("1 mints could not be read")
  })

  test("at most 100 are listed, the rest counted", async () => {
    const { cluster, read } = setup()
    for (let index = 0; index < MAX_DELEGATIONS + 5; index++) {
      const mint = testAddress(3000 + index)
      cluster.addMint(mint)
      cluster.addAssociatedTokenAccount(OWNER, mint, { delegate: DELEGATE, delegatedAmount: 1n })
    }

    const result = await read()

    expect(result.items).toHaveLength(MAX_DELEGATIONS)
    expect(result.omitted).toBe(5)
    expect(cluster.requestsOf("getMultipleAccounts").map(([addresses]) => (addresses as string[]).length)).toEqual([
      100, 100,
    ])
  })

  test("one slot: the second token program and the mints are read at the first answer's slot or later", async () => {
    const { cluster, read } = setup()
    cluster.addAssociatedTokenAccount(OWNER, STABLE, { delegate: DELEGATE, delegatedAmount: 1n })
    let listed = 0
    cluster.onRequest = ({ method }) => {
      if (method === "getTokenAccountsByOwner" && ++listed === 2) cluster.advance(2)
    }

    const result = await read()

    expect(result.slot).toEqual({ slot: "2000", slots: { from: "2000", to: "2002" } })
    const configs = ["getTokenAccountsByOwner", "getMultipleAccounts"].flatMap((method) =>
      cluster.requestsOf(method).map((params) => params.at(-1) as Record<string, unknown>),
    )
    expect(configs.map(({ minContextSlot }) => minContextSlot)).toEqual([undefined, 2000, 2000])
  })

  test("a field of another method is refused, for each of the new methods", async () => {
    const { call } = setup()
    const refused = [
      { method: "delegations", owner: OWNER, limit: 5 },
      { method: "portfolio", owner: OWNER, address: OWNER },
      { method: "activity", address: OWNER, owner: OWNER },
      { method: "token", token: STABLE, query: "usdc" },
      { method: "price", query: "usdc", owner: OWNER },
    ]
    for (const args of refused) {
      const field = Object.keys(args).at(-1)
      await expect(call({ ...args, chain: args.method === "price" ? undefined : "solana" })).rejects.toMatchObject({
        code: "invalid_argument",
        message: `Method "${args.method}" takes no \`${field}\`.`,
      })
    }
  })

  test("a call without an owner, or with one that is no address, is invalid_argument; the chain's key is needed", async () => {
    const { read, call } = setup()
    await expect(read({ owner: undefined })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(read({ owner: "nope" })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(call({ method: "delegations", chain: undefined, owner: OWNER })).rejects.toMatchObject({
      code: "invalid_argument",
    })
  })
})

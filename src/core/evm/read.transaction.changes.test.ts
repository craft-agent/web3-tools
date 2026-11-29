import { describe, expect, test } from "bun:test"
import { erc721TransferLog, transferBatchLog, transferLog, transferSingleLog, wrappedLog } from "./read.fixtures"
import { ALICE, BOB, setupTransaction, TX_BLOCK } from "./read.transaction.fixtures"
import { MAX_HOLDERS, MAX_NFT_TRANSFERS, MAX_TOKEN_FACTS } from "./read.transaction.limits"

const TOKEN_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7"
const OTHER = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const COLLECTION = "0x1111111111111111111111111111111111111111"

/** The `n`th token of a run of them. */
const token = (n: number) => `0x${"2".repeat(38)}${n.toString(16).padStart(2, "0")}`

describe("transaction: token balance changes", () => {
  test("per holder per token, net of every transfer, with the symbol and decimals read at the transaction's block", async () => {
    const { fake, add, read } = setupTransaction()
    fake.addErc20(TOKEN_ADDRESS, { decimals: 6, symbol: "AAA" })
    fake.addErc20(OTHER, { decimals: 18, symbol: "BBB" })
    const hash = add({
      logs: [
        transferLog(TOKEN_ADDRESS, ALICE, BOB, 3_000_000n),
        transferLog(TOKEN_ADDRESS, BOB, ALICE, 1_000_000n),
        transferLog(OTHER, ALICE, BOB, 10n ** 18n / 2n),
        transferLog(OTHER, BOB, ALICE, 10n ** 18n / 2n),
      ],
    })

    const { balance_changes } = await read(hash)

    expect(balance_changes?.tokens).toEqual([
      {
        token: TOKEN_ADDRESS,
        symbol: "AAA",
        decimals: 6,
        basis: "transfer",
        holders: [
          { address: ALICE, change: "-2" },
          { address: BOB, change: "+2" },
        ],
        holders_omitted: 0,
      },
      { token: OTHER, symbol: "BBB", decimals: 18, basis: "transfer", holders: [], holders_omitted: 0 },
    ])
    expect(new Set(fake.stateBlocks())).toEqual(new Set([`0x${TX_BLOCK.toString(16)}`]))
  })

  test("a mint and a burn show the zero address as the holder", async () => {
    const { fake, add, read } = setupTransaction()
    fake.addErc20(TOKEN_ADDRESS, { decimals: 0 })
    const zero = `0x${"0".repeat(40)}`
    const { balance_changes } = await read(add({ logs: [transferLog(TOKEN_ADDRESS, zero, ALICE, 7n)] }))
    expect(balance_changes?.tokens[0]?.holders).toEqual([
      { address: zero, change: "-7" },
      { address: ALICE, change: "+7" },
    ])
  })

  test(`only the first ${MAX_TOKEN_FACTS} tokens' facts are read; the rest are raw and counted`, async () => {
    const { fake, add, read } = setupTransaction()
    const tokens = Array.from({ length: MAX_TOKEN_FACTS + 2 }, (_, index) => token(index + 1))
    for (const address of tokens) fake.addErc20(address, { decimals: 2, symbol: "T" })
    const { balance_changes } = await read(
      add({ logs: tokens.map((address) => transferLog(address, ALICE, BOB, 150n)) }),
    )
    expect(balance_changes?.tokens.map(({ decimals }) => decimals)).toEqual([
      ...Array.from({ length: MAX_TOKEN_FACTS }, () => 2),
      null,
      null,
    ])
    expect(balance_changes?.tokens[0]?.holders[1]).toEqual({ address: BOB, change: "+1.5" })
    expect(balance_changes?.tokens.at(-1)).toMatchObject({
      symbol: null,
      holders: [{ change: "-150" }, { change: "+150" }],
    })
    expect(balance_changes?.facts_omitted).toBe(2)
  })

  test("a token that does not answer decimals() is shown raw, and holders past the cap are counted", async () => {
    const { fake, add, read } = setupTransaction()
    fake.addErc20(TOKEN_ADDRESS, { decimals: "revert" })
    const recipients = Array.from({ length: MAX_HOLDERS + 3 }, (_, index) => token(index + 1))
    const { balance_changes } = await read(
      add({ logs: recipients.map((to) => transferLog(TOKEN_ADDRESS, ALICE, to, 2n)) }),
    )
    const [change] = balance_changes?.tokens ?? []
    expect(change).toMatchObject({ symbol: null, decimals: null, holders_omitted: 4 })
    expect(change?.holders).toHaveLength(MAX_HOLDERS)
    expect(change?.holders[0]).toEqual({ address: ALICE, change: `-${2 * recipients.length}` })
  })

  test("WETH-style deposits and withdrawals count for a token that emits no Transfer, and for no other", async () => {
    const { fake, add, read } = setupTransaction()
    fake.addErc20(TOKEN_ADDRESS, { decimals: 18, symbol: "WETH" })
    fake.addErc20(OTHER, { decimals: 18, symbol: "TKN" })
    fake.addContract(COLLECTION)
    const hash = add({
      logs: [
        wrappedLog(TOKEN_ADDRESS, ALICE, 5n * 10n ** 18n),
        wrappedLog(TOKEN_ADDRESS, BOB, 10n ** 18n, true),
        wrappedLog(OTHER, ALICE, 10n ** 18n),
        transferLog(OTHER, ALICE, BOB, 10n ** 18n),
        wrappedLog(COLLECTION, ALICE, 1n),
      ],
    })

    const { balance_changes } = await read(hash)

    expect(balance_changes?.tokens).toMatchObject([
      {
        token: OTHER,
        basis: "transfer",
        holders: [
          { address: ALICE, change: "-1" },
          { address: BOB, change: "+1" },
        ],
      },
      {
        token: TOKEN_ADDRESS,
        symbol: "WETH",
        basis: "deposit_withdrawal",
        holders: [
          { address: ALICE, change: "+5" },
          { address: BOB, change: "-1" },
        ],
      },
    ])
  })

  test("the native coin: the sender pays the fee and, if it landed, the value; a failed one only the fee", async () => {
    const { add, read } = setupTransaction()
    const landed = await read(add({ value: 2n * 10n ** 18n, gasUsed: 21_000n }))
    expect(landed.balance_changes?.native).toEqual([
      { address: ALICE, change: "-2.00042 ETH" },
      { address: BOB, change: "+2 ETH" },
    ])
    const failed = await read(add({ value: 2n * 10n ** 18n, gasUsed: 21_000n, status: 0 }))
    expect(failed.balance_changes?.native).toEqual([{ address: ALICE, change: "-0.00042 ETH" }])
    const toSelf = await read(add({ to: ALICE, value: 5n, gasUsed: 21_000n }))
    expect(toSelf.balance_changes?.native).toEqual([{ address: ALICE, change: "-0.00042 ETH" }])
  })

  test("internal transfers are never read, with or without logs", async () => {
    const { add, read } = setupTransaction()
    expect((await read(add())).not_read).toContain("internal_transfers")
    expect((await read(add({ logs: [transferLog(TOKEN_ADDRESS, ALICE, BOB, 1n)] }))).not_read).toContain(
      "internal_transfers",
    )
  })
})

describe("transaction: NFT transfers", () => {
  test("ERC-721 by its four topics, and ERC-1155's single and batch transfers", async () => {
    const { add, read } = setupTransaction()
    const hash = add({
      logs: [
        erc721TransferLog(COLLECTION, ALICE, BOB, 42n),
        transferSingleLog(OTHER, ALICE, ALICE, BOB, 7n, 3n),
        transferBatchLog(OTHER, ALICE, BOB, ALICE, [
          [1n, 10n],
          [2n, 20n],
        ]),
      ],
    })

    const { nft_transfers, nft_transfers_omitted, balance_changes } = await read(hash)

    expect(nft_transfers).toEqual([
      { standard: "erc721", token: COLLECTION, token_id: "42", amount: "1", from: ALICE, to: BOB, operator: null },
      { standard: "erc1155", token: OTHER, token_id: "7", amount: "3", from: ALICE, to: BOB, operator: ALICE },
      { standard: "erc1155", token: OTHER, token_id: "1", amount: "10", from: BOB, to: ALICE, operator: ALICE },
      { standard: "erc1155", token: OTHER, token_id: "2", amount: "20", from: BOB, to: ALICE, operator: ALICE },
    ])
    expect(nft_transfers_omitted).toBe(0)
    expect(balance_changes?.tokens).toEqual([])
  })

  test(`at most ${MAX_NFT_TRANSFERS} are listed, and the rest counted`, async () => {
    const { add, read } = setupTransaction()
    const logs = Array.from({ length: MAX_NFT_TRANSFERS + 10 }, (_, id) =>
      erc721TransferLog(COLLECTION, ALICE, BOB, BigInt(id)),
    )
    const { nft_transfers, nft_transfers_omitted } = await read(add({ logs }))
    expect(nft_transfers).toHaveLength(MAX_NFT_TRANSFERS)
    expect(nft_transfers_omitted).toBe(10)
  })

  test("a log of the right topic that does not decode is not a transfer", async () => {
    const { add, read } = setupTransaction()
    const log = erc721TransferLog(COLLECTION, ALICE, BOB, 1n)
    const { nft_transfers, balance_changes } = await read(
      add({
        logs: [
          { ...log, data: "0x00" },
          { ...log, topics: log.topics.slice(0, 2) },
        ],
      }),
    )
    expect(nft_transfers).toEqual([])
    expect(balance_changes?.tokens).toEqual([])
  })
})

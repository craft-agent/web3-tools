import { beforeEach, describe, expect, test } from "bun:test"
import { TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { transferLog } from "./read.fixtures"
import { ALICE, BOB, GWEI, setupTransaction, transferData, TX_BLOCK } from "./read.transaction.fixtures"
import { signWithHardhat, EXAMPLE_REQUEST } from "./testing.sign"

const ETHER = 10n ** 18n
const AMOUNT = 5_000_000n

beforeEach(resetVerifiedCache)

describe("transaction: a confirmed token transfer", () => {
  async function tokenTransfer() {
    const rig = setupTransaction()
    rig.fake.addErc20(TOKEN_ADDRESS, { decimals: 6, symbol: "USDX" })
    rig.services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI, name: "Token" })
    const hash = rig.add({
      to: TOKEN_ADDRESS,
      data: transferData(BOB, AMOUNT),
      gasUsed: 50_000n,
      gasLimit: 100_000n,
      logs: [transferLog(TOKEN_ADDRESS, ALICE, BOB, AMOUNT)],
    })
    return { ...rig, hash }
  }

  test("its fields, fee, decoded call, decoded events and what changed hands", async () => {
    const { read, hash } = await tokenTransfer()

    const transaction = await read(hash)

    expect(transaction).toMatchObject({
      status: "confirmed",
      block: "95",
      confirmations: 6,
      type: "eip1559",
      from: ALICE,
      to: TOKEN_ADDRESS,
      nonce: "0",
      value: "0 ETH",
      position: 0,
      time: "1970-01-01T00:19:00Z",
      created_contract: null,
      gas: { limit: "100000", used: "50000", price_gwei: "20", base_fee_gwei: "10" },
      fee: { total: "0.001 ETH", burned: "0.0005 ETH", priority: "0.0005 ETH", l1_data: null },
      call: {
        block: "95",
        abi: { contract: { status: "verified", source: "sourcify", name: "Token" }, implementation: null },
        decoding: { source: "verified", name: "transfer", inputs: [{ value: BOB }, { value: String(AMOUNT) }] },
        signatures: "not_needed",
      },
      events: [
        {
          index: 0,
          address: TOKEN_ADDRESS,
          decoding: {
            source: "known",
            name: "Transfer",
            inputs: [{ value: ALICE }, { value: BOB }, { value: String(AMOUNT) }],
          },
        },
      ],
      events_omitted: 0,
      emitters: [{ address: TOKEN_ADDRESS, abi: { contract: { status: "verified" }, implementation: null } }],
      abi_lookups_omitted: 0,
      balance_changes: {
        native: [{ address: ALICE, change: "-0.001 ETH" }],
        tokens: [
          {
            token: TOKEN_ADDRESS,
            symbol: "USDX",
            decimals: 6,
            basis: "transfer",
            holders: [
              { address: ALICE, change: "-5" },
              { address: BOB, change: "+5" },
            ],
            holders_omitted: 0,
          },
        ],
        tokens_omitted: 0,
        facts_omitted: 0,
      },
      nft_transfers: [],
      nft_transfers_omitted: 0,
      not_read: ["internal_transfers"],
    })
    expect(transaction.ledger).toBeNull()
    expect(transaction).not.toHaveProperty("revert")
  })

  test("every state read, the symbol and decimals included, is at the transaction's block", async () => {
    const { fake, read, hash } = await tokenTransfer()
    fake.requests.length = 0
    await read(hash)
    const blocks = fake.stateBlocks()
    expect(blocks.length).toBeGreaterThan(2)
    expect(new Set(blocks)).toEqual(new Set(["0x5f"]))
    expect(fake.requestsOf("eth_getBlockByNumber").map(([tag]) => tag)).toContain(`0x${TX_BLOCK.toString(16)}`)
  })

  test("the signature database is asked only for what no ABI knows", async () => {
    const { services, read, hash } = await tokenTransfer()
    await read(hash)
    expect(services.signatures.requests).toHaveLength(0)
  })
})

describe("transaction: other shapes", () => {
  test("a transfer of the native coin moves its value from the sender to the recipient", async () => {
    const { read, add } = setupTransaction()
    const hash = add({ value: ETHER, gasUsed: 21_000n })
    expect(await read(hash)).toMatchObject({
      value: "1 ETH",
      call: null,
      fee: { total: "0.00042 ETH" },
      balance_changes: {
        native: [
          { address: ALICE, change: "-1.00042 ETH" },
          { address: BOB, change: "+1 ETH" },
        ],
        tokens: [],
      },
    })
  })

  test("a contract creation: no recipient, no call, and the contract it made", async () => {
    const { read, add } = setupTransaction()
    const hash = add({ to: null, creates: TOKEN_ADDRESS, data: "0x6080", value: 3n })
    expect(await read(hash)).toMatchObject({
      to: null,
      created_contract: TOKEN_ADDRESS,
      call: null,
      balance_changes: {
        native: [{ address: ALICE }, { address: TOKEN_ADDRESS, change: "+0.000000000000000003 ETH" }],
      },
    })
  })

  test("a block without a base fee burns nothing: the whole price is the tip", async () => {
    const { fake, read, add } = setupTransaction()
    fake.setBlock(TX_BLOCK, { baseFee: null })
    expect(await read(add({ gasUsed: 21_000n }))).toMatchObject({
      gas: { base_fee_gwei: null },
      fee: { burned: "0 ETH", priority: "0.00042 ETH" },
    })
  })

  test("a transaction in the head block is read at that block, with one confirmation", async () => {
    const { read, add } = setupTransaction()
    expect(await read(add({ block: 100n }))).toMatchObject({ block: "100", confirmations: 1 })
  })

  test("a node that has the receipt but not the transaction gives the status alone", async () => {
    const { fake, read, add } = setupTransaction()
    const hash = add()
    fake.inject("eth_getTransactionByHash", { result: null })
    const transaction = await read(hash)
    expect(transaction).toMatchObject({ status: "confirmed", block: "95" })
    expect(transaction).not.toHaveProperty("from")
  })

  test("a transaction the node answers wrongly is upstream_error", async () => {
    const { fake, call, add } = setupTransaction()
    const hash = add()
    fake.inject("eth_getTransactionByHash", { result: { hash, from: "nope" } })
    await expect(call({ method: "transaction", hash })).rejects.toMatchObject({ code: "upstream_error" })
  })
})

describe("transaction: pending", () => {
  test("what the transaction asks for, its data decoded at the latest block, and nothing from a receipt", async () => {
    const { fake, services, call } = setupTransaction()
    fake.setBalance(ALICE, 10n * ETHER)
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const { raw, hash } = await signWithHardhat({
      ...EXAMPLE_REQUEST,
      chainId: 1,
      to: TOKEN_ADDRESS,
      value: 0n,
      data: transferData(BOB, AMOUNT),
      gasLimit: 100_000n,
      maxFeePerGas: 30n * GWEI,
    })
    await fake.client().call("eth_sendRawTransaction", [raw])

    const { transaction } = await call({ method: "transaction", hash })

    expect(transaction).toMatchObject({
      status: "pending",
      block: null,
      confirmations: null,
      type: "eip1559",
      from: ALICE,
      to: TOKEN_ADDRESS,
      position: null,
      time: null,
      gas: { limit: "100000", used: null, price_gwei: null, base_fee_gwei: null },
      fee: null,
      call: { block: "100", decoding: { source: "verified", name: "transfer" } },
      not_read: ["internal_transfers"],
    })
    for (const absent of ["events", "balance_changes", "nft_transfers", "revert"]) {
      expect(transaction).not.toHaveProperty(absent)
    }
  })
})

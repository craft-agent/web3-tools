import { describe, expect, test } from "bun:test"
import { authorization } from "micro-eth-signer"
import { AUTHORIZATION_WARNING } from "./read.decode"
import { HARDHAT_KEY_0 } from "../signer/testing"
import { ADMIN_ADDRESS } from "./abi.fixtures"
import { ALICE, setupTransaction } from "./read.transaction.fixtures"

describe("transaction: the L1 data fee", () => {
  test("an OP Stack receipt's l1Fee is the data fee, and part of the total", async () => {
    const { add, read } = setupTransaction("base")
    const hash = add({ gasUsed: 21_000n, l1Fee: 10n ** 12n })
    expect(await read(hash)).toMatchObject({
      fee: { total: "0.000421 ETH", burned: "0.00021 ETH", priority: "0.00021 ETH", l1_data: "0.000001 ETH" },
      not_read: ["internal_transfers", "operator_fee"],
    })
  })

  test("a receipt without it is null, and the part the chain has is named", async () => {
    const { add, read } = setupTransaction("base")
    expect(await read(add({ gasUsed: 21_000n }))).toMatchObject({
      fee: { total: "0.00042 ETH", l1_data: null },
      not_read: ["internal_transfers", "l1_data_fee", "operator_fee"],
    })
    const scroll = setupTransaction("scroll")
    expect((await scroll.read(scroll.add())).not_read).toEqual(["internal_transfers", "l1_data_fee"])
  })

  test("a chain with no fee beyond gas names nothing", async () => {
    const { add, read } = setupTransaction("ethereum")
    expect(await read(add())).toMatchObject({ fee: { l1_data: null }, not_read: ["internal_transfers"] })
  })

  test("a node that gives neither an effective price nor the transaction's own leaves the fee unread", async () => {
    const { fake, add, read } = setupTransaction()
    const hash = add()
    const receipt = await fake.client().call<Record<string, unknown>>("eth_getTransactionReceipt", [hash])
    const { effectiveGasPrice: _price, ...bare } = receipt
    const tx = await fake.client().call<Record<string, unknown>>("eth_getTransactionByHash", [hash])
    const { gasPrice: _own, ...held } = tx
    fake.inject("eth_getTransactionReceipt", { result: bare })
    fake.inject("eth_getTransactionByHash", { result: held })
    expect(await read(hash)).toMatchObject({
      gas: { used: "21000", price_gwei: null },
      fee: null,
      not_read: ["internal_transfers", "fees"],
    })
  })
})

describe("transaction: EIP-7702 authorizations", () => {
  test("the chain, delegate, nonce and the signer, recovered from the signature and never returned", async () => {
    const { add, read } = setupTransaction()
    const signed = authorization.sign({ chainId: 1n, address: ADMIN_ADDRESS, nonce: 4n }, HARDHAT_KEY_0)
    const hash = add({ to: ALICE, type: 4, authorizationList: [signed, { ...signed, r: 5n, s: 6n }] })

    const transaction = await read(hash)

    expect(transaction.type).toBe("set_code")
    expect(transaction.authorizations).toEqual([
      { chain_id: "1", delegate: ADMIN_ADDRESS, nonce: "4", warning: AUTHORIZATION_WARNING, signer: ALICE },
      { chain_id: "1", delegate: ADMIN_ADDRESS, nonce: "4", warning: AUTHORIZATION_WARNING, signer: null },
    ])
    expect(JSON.stringify(transaction)).not.toMatch(/"(r|s|yParity)"/)
  })

  test("a transaction of another type has none", async () => {
    const { add, read } = setupTransaction()
    expect(await read(add())).not.toHaveProperty("authorizations")
  })

  test("types by the names a block counts them under", async () => {
    const { add, read } = setupTransaction()
    const types = await Promise.all([0, 1, 2, 3, 4, 0x7e].map(async (type) => (await read(add({ type }))).type))
    expect(types).toEqual(["legacy", "access_list", "eip1559", "blob", "set_code", "other"])
  })
})

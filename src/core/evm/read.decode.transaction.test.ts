import { beforeEach, describe, expect, test } from "bun:test"
import { Transaction } from "micro-eth-signer"
import { HARDHAT_KEY_0 } from "../signer/testing"
import { encodeCall } from "./abi.codec"
import { TOKEN_ABI, TOKEN_ADDRESS, ADMIN_ADDRESS } from "./abi.fixtures"
import { parseSignature } from "./abi.signature"
import { resetVerifiedCache } from "./abi.sources"
import { setupDecode } from "./read.decode.fixtures"
import { EXAMPLE_REQUEST, HARDHAT_ADDRESS_0, signWithHardhat } from "./testing.sign"
import { unsignedEvmTransactionHex } from "./transaction"

const transferCall = encodeCall(parseSignature("transfer(address,uint256)"), [ADMIN_ADDRESS, "7"])
const REQUEST = { ...EXAMPLE_REQUEST, chainId: 1, to: TOKEN_ADDRESS, value: 0n, data: transferCall, nonce: 5n }

beforeEach(resetVerifiedCache)

function signedBy(fields: Record<string, unknown>): string {
  return Transaction.prepare(fields as never, false)
    .signBy(HARDHAT_KEY_0)
    .toHex()
}

describe("decode a raw transaction", () => {
  test("a signed EIP-1559 one: its fields, the recovered sender, the call, and never the signature", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const { raw } = await signWithHardhat(REQUEST)

    const result = await decode({ data: raw, chain: "ethereum" })

    expect(result).toMatchObject({
      kind: "transaction",
      chain: "ethereum",
      to: { address: TOKEN_ADDRESS, ens: null },
      abi: { contract: { status: "verified" } },
      signatures: "not_needed",
      transaction: {
        type: "eip1559",
        chain_id: "1",
        nonce: "5",
        to: TOKEN_ADDRESS,
        value: "0",
        gas_limit: "21000",
        gas_price: null,
        max_fee_per_gas: "20000000000",
        max_priority_fee_per_gas: "1000000000",
        data_bytes: 68,
        call: {
          source: "verified",
          name: "transfer",
          inputs: [
            { name: "to", value: ADMIN_ADDRESS },
            { name: "value", value: "7" },
          ],
        },
        signed: true,
        from: HARDHAT_ADDRESS_0,
      },
    })
    expect(Object.keys(result.transaction ?? {}).sort()).toEqual(
      [
        "type",
        "chain_id",
        "nonce",
        "to",
        "value",
        "gas_limit",
        "gas_price",
        "max_fee_per_gas",
        "max_priority_fee_per_gas",
        "data_bytes",
        "call",
        "signed",
        "from",
      ].sort(),
    )
    const shown = JSON.stringify(result)
    expect(shown).not.toContain(raw.slice(2))
    expect(shown).not.toContain(raw.slice(-130))
  })

  test("is the default for bytes that parse as a transaction, and the call is decoded without `chain`", async () => {
    const { fake, decode } = setupDecode()
    const { raw } = await signWithHardhat(REQUEST)
    const result = await decode({ data: raw })
    expect(result).toMatchObject({ kind: "transaction", chain: null, block: null, to: null, abi: null, proxy: null })
    expect(result.transaction?.call).toMatchObject({ source: "known", name: "transfer" })
    expect(fake.requests).toHaveLength(0)
  })

  test("an unsigned transaction has no sender", async () => {
    const { decode } = setupDecode()
    const result = await decode({ data: unsignedEvmTransactionHex(REQUEST), as: "transaction" })
    expect(result.transaction).toMatchObject({ signed: false, from: null, nonce: "5" })
  })

  test("a legacy transaction and a plain transfer, whose data holds no call", async () => {
    const { decode } = setupDecode()
    const legacy = signedBy({
      type: "legacy",
      chainId: 1n,
      nonce: 1n,
      gasPrice: 3n * 10n ** 9n,
      gasLimit: 21_000n,
      to: ADMIN_ADDRESS,
      value: 1n,
      data: "0x",
    })
    const result = await decode({ data: legacy })
    expect(result.transaction).toMatchObject({
      type: "legacy",
      chain_id: "1",
      gas_price: "3000000000",
      max_fee_per_gas: null,
      to: ADMIN_ADDRESS,
      value: "1",
      data_bytes: 0,
      call: null,
      from: HARDHAT_ADDRESS_0,
    })
  })

  test("a contract creation has no `to` and no call", async () => {
    const { decode } = setupDecode()
    const creation = signedBy({
      type: "eip1559",
      chainId: 1n,
      nonce: 0n,
      maxFeePerGas: 10n ** 10n,
      maxPriorityFeePerGas: 10n ** 9n,
      gasLimit: 100_000n,
      to: "0x",
      value: 0n,
      data: "0x6080604052",
      accessList: [],
    })
    expect((await decode({ data: creation })).transaction).toMatchObject({ to: null, call: null, data_bytes: 5 })
  })

  test("an EIP-7702 transaction lists each authorization with its delegate and a warning", async () => {
    const { decode } = setupDecode()
    const raw = signedBy({
      type: "eip7702",
      chainId: 1n,
      nonce: 0n,
      maxFeePerGas: 10n ** 10n,
      maxPriorityFeePerGas: 10n ** 9n,
      gasLimit: 100_000n,
      to: HARDHAT_ADDRESS_0,
      value: 0n,
      data: "0x",
      accessList: [],
      authorizationList: [{ chainId: 0n, address: TOKEN_ADDRESS, nonce: 3n, yParity: 0, r: 1n, s: 1n }],
    })
    const { transaction } = await decode({ data: raw })
    expect(transaction?.type).toBe("eip7702")
    expect(transaction?.authorizations).toEqual([
      {
        chain_id: "0",
        delegate: TOKEN_ADDRESS,
        nonce: "3",
        warning: expect.stringContaining("sets the code of the signer's account to a delegation"),
      },
    ])
    expect(JSON.stringify(transaction)).not.toContain('"r"')
  })

  test("a chain other than the transaction's reads nothing and decodes without the ABI", async () => {
    const { fake, services, decode } = setupDecode("base")
    services.sourcify.add(8453, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const { raw } = await signWithHardhat(REQUEST)
    const result = await decode({ data: raw, chain: "base" })
    expect(result).toMatchObject({ chain: null, block: null, abi: null, proxy: null })
    expect(result.transaction?.call).toMatchObject({ source: "known" })
    expect(fake.requests).toHaveLength(0)
    expect(services.sourcify.requests).toHaveLength(0)
  })

  test("`as` transaction on bytes that are none is refused, and other bytes are a call", async () => {
    const { decode, refused } = setupDecode()
    await expect(refused({ data: transferCall, as: "transaction" })).rejects.toThrow("raw transaction")
    expect((await decode({ data: "0x02000000" })).kind).toBe("call")
    expect((await decode({ data: "0xc0" })).kind).toBe("call")
  })

  test("takes the contract from the transaction, so `to` is refused", async () => {
    const { refused } = setupDecode()
    const { raw } = await signWithHardhat(REQUEST)
    await expect(refused({ data: raw, to: TOKEN_ADDRESS, chain: "ethereum" })).rejects.toThrow("leave `to` out")
    await expect(refused({ data: raw, block: 5 })).rejects.toThrow("`block` only with `chain`")
  })
})

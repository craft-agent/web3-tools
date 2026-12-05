import { describe, expect, test } from "bun:test"
import { ADDRESS, asset, CHECKSUMMED, evm, expectInvalid, send, user, wireOf } from "./action.fixtures"

/** `CHECKSUMMED` with one letter in the other case, which no checksum is. */
const WRONG_CHECKSUM = CHECKSUMMED.replace(/[a-f]/i, (letter) =>
  letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
)

describe("a user-signed action", () => {
  test("writes an address in lower case, and takes a checksummed one", () => {
    expect(wireOf(send({ destination: CHECKSUMMED })).destination).toBe(ADDRESS)
    expect(wireOf(send({ destination: ADDRESS.toUpperCase().replace("0X", "0x") })).destination).toBe(ADDRESS)
    expect(wireOf(evm({ destinationRecipient: CHECKSUMMED })).destinationRecipient).toBe(ADDRESS)
    expect(wireOf(asset({ destination: CHECKSUMMED })).destination).toBe(ADDRESS)
  })

  test.each([
    ["an address of 39 digits", ADDRESS.slice(0, -1)],
    ["an address with a wrong checksum", WRONG_CHECKSUM],
    ["a name", "vitalik.eth"],
    ["no address", undefined],
  ])("refuses %s", (_name, destination) => {
    expect(WRONG_CHECKSUM).not.toBe(CHECKSUMMED)
    expectInvalid(send({ destination }))
    expectInvalid(asset({ destination }))
    expectInvalid(evm({ destinationRecipient: destination }))
  })

  test.each([
    ["a token with no colon", "USDC"],
    ["a token with no name", ":0xeb62eee3685fc4c43992febcd9e75443"],
    ["a token with a colon in its name", "US:DC:0xeb62eee3685fc4c43992febcd9e75443"],
    ["a token with whitespace in its name", "US DC:0xeb62eee3685fc4c43992febcd9e75443"],
    ["a token id in upper case", "USDC:0xEB62EEE3685FC4C43992FEBCD9E75443"],
    ["a token id of 31 digits", "USDC:0xeb62eee3685fc4c43992febcd9e7544"],
    ["a token id with no 0x", "USDC:eb62eee3685fc4c43992febcd9e75443"],
    ["a token that is a number", 1],
  ])("refuses %s", (_name, token) => {
    expectInvalid(asset({ token }))
    expectInvalid(user({ type: "spotSend", destination: ADDRESS, token, amount: "1" }))
  })

  test("a dex is the perps one or the spot one", () => {
    expect(wireOf(asset({ sourceDex: "", destinationDex: "spot" })).destinationDex).toBe("spot")
    for (const dex of ["perp", "SPOT", "xyz", undefined]) {
      expectInvalid(asset({ sourceDex: dex }))
      expectInvalid(asset({ destinationDex: dex }))
      expectInvalid(evm({ sourceDex: dex }))
    }
  })

  test("a chain id is a whole number from 0 to 2^32 - 1", () => {
    expect(wireOf(evm({ destinationChainId: 0 })).destinationChainId).toBe(0)
    expect(wireOf(evm({ destinationChainId: 2 ** 32 - 1 })).destinationChainId).toBe(2 ** 32 - 1)
    for (const bad of [-1, 1.5, 2 ** 32, "3", undefined]) expectInvalid(evm({ destinationChainId: bad }))
  })

  test("a class transfer's direction is a flag", () => {
    expectInvalid(user({ type: "usdClassTransfer", amount: "1", toPerp: "yes" }))
  })

  test("what the package never varies is fixed on the wire", () => {
    expect(wireOf(asset())).toMatchObject({ fromSubAccount: "" })
    expect(wireOf(evm())).toMatchObject({ token: "USDC", addressEncoding: "hex", gasLimit: 200000, data: "0x" })
    expect(wireOf(asset())).toMatchObject({ signatureChainId: "0x66eee", hyperliquidChain: "Testnet" })
    expect(wireOf({ ...(send() as object), network: "mainnet" })).toMatchObject({ hyperliquidChain: "Mainnet" })
  })
})

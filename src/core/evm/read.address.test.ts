import { beforeEach, describe, expect, test } from "bun:test"
import { ADMIN_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { setupRead } from "./read.fixtures"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0 } from "./testing.sign"

const ETHER = 10n ** 18n
const NFT_ADDRESS = "0x1111111111111111111111111111111111111111"
const SEMI_FUNGIBLE_ADDRESS = "0x2222222222222222222222222222222222222222"

beforeEach(resetVerifiedCache)

function setup(chain = "ethereum") {
  const rig = setupRead(chain)
  return {
    ...rig,
    read: async (args: Record<string, unknown>) => (await rig.call({ method: "address", ...args })).address!,
  }
}

describe("address: an account", () => {
  test("its balance, nonce and block, and no contract facts", async () => {
    const { fake, services, read } = setup()
    fake.setBalance(HARDHAT_ADDRESS_0, 3n * ETHER + ETHER / 2n).setNonce(HARDHAT_ADDRESS_0, 7n)

    const result = await read({ address: HARDHAT_ADDRESS_0.toLowerCase() })

    expect(result).toEqual({
      chain: "ethereum",
      address: HARDHAT_ADDRESS_0,
      ens: { chain: "ethereum", resolved_from: null, primary: { name: null, status: "read" } },
      block: { number: "100", hash: blockHashOf(100n) },
      balance: "3.5 ETH",
      nonce: "7",
      kind: "account",
      code_size: 0,
      proxy: null,
      standards: null,
      verified: null,
      explorer: `https://etherscan.io/address/${HARDHAT_ADDRESS_0}`,
    })
    expect(services.sourcify.requests).toHaveLength(0)
  })

  test("an EIP-7702 account: its delegate, which is not looked up", async () => {
    const { fake, services, read } = setup("base")
    fake.setCode(HARDHAT_ADDRESS_0, `0xef0100${ADMIN_ADDRESS.slice(2).toLowerCase()}`)

    expect(await read({ address: HARDHAT_ADDRESS_0 })).toMatchObject({
      kind: "delegated_account",
      code_size: 23,
      delegate_to: ADMIN_ADDRESS,
      proxy: null,
      standards: null,
      verified: null,
    })
    expect(services.sourcify.requests).toHaveLength(0)
    expect(services.etherscan.requests).toHaveLength(0)
  })

  test("the native symbol of the chain", async () => {
    const { fake, read } = setup("polygon")
    fake.setBalance(HARDHAT_ADDRESS_0, ETHER)
    expect((await read({ address: HARDHAT_ADDRESS_0 })).balance).toBe("1 POL")
  })
})

describe("address: a contract", () => {
  test("an ERC-20 behind a proxy: the pattern, the standard with its evidence and the verification", async () => {
    const { fake, services, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { decimals: 6, balances: { [HARDHAT_ADDRESS_0]: 5n } })
    fake.setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI, name: "Token", match: "exact_match" })

    const result = await read({ address: TOKEN_ADDRESS })

    expect(result).toMatchObject({
      kind: "contract",
      code_size: 5,
      proxy: { type: "eip1967", implementation: IMPLEMENTATION_ADDRESS },
      standards: [
        {
          standard: "erc20",
          evidence: ["decimals() answered 6", "totalSupply() answered a word", "balanceOf(address(0)) answered a word"],
        },
      ],
      verified: { status: "verified", source: "sourcify", name: "Token", match: "exact_match" },
    })
    expect(result).not.toHaveProperty("delegate_to")
  })

  test("NFT collections by ERC-165, and a contract that shows no standard", async () => {
    const { fake, read } = setup()
    fake.addErc721(NFT_ADDRESS, { interfaces: ["0x80ac58cd"] })
    fake.addErc1155(SEMI_FUNGIBLE_ADDRESS, { interfaces: ["d9b67a26"] })
    fake.addContract(TOKEN_ADDRESS)
    expect((await read({ address: NFT_ADDRESS })).standards).toEqual([
      { standard: "erc721", evidence: ["supportsInterface(0x80ac58cd) answered true"] },
    ])
    expect((await read({ address: SEMI_FUNGIBLE_ADDRESS })).standards).toEqual([
      { standard: "erc1155", evidence: ["supportsInterface(0xd9b67a26) answered true"] },
    ])
    expect((await read({ address: TOKEN_ADDRESS })).standards).toEqual([])
  })

  test("a lookup that failed is not_read, never unverified", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    const { verified } = await read({ address: TOKEN_ADDRESS })
    expect(verified?.status).toBe("not_read")
  })

  test("every state value at one block, the standards' batch included", async () => {
    const { fake, services, read } = setup()
    fake.addErc20(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })

    const result = await read({ address: TOKEN_ADDRESS, block: 90 })

    expect(result.block).toEqual({ number: "90", hash: blockHashOf(90n) })
    const blocks = fake.stateBlocks()
    expect(blocks.length).toBeGreaterThan(5)
    expect(new Set(blocks.filter((block) => block !== "latest"))).toEqual(new Set(["0x5a"]))
  })

  test("a past block on a node that keeps no history is no_history, never another block's answer", async () => {
    const { fake, read } = setup()
    fake.historyFrom = 95
    await expect(read({ address: HARDHAT_ADDRESS_0, block: 90 })).rejects.toMatchObject({
      code: "upstream_error",
      details: { reason: "no_history", block: "90" },
    })
    expect((await read({ address: HARDHAT_ADDRESS_0, block: 96 })).block.number).toBe("96")
  })
})

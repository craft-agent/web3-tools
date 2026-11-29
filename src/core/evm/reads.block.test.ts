import { describe, expect, test } from "bun:test"
import { declaresDecimals, erc20Allowance, operatorApproved } from "./reads.approval"
import { erc1155Balance, erc721Owner, nftStandard } from "./reads.nft"
import { callView, declaredSymbol, erc20Balance, nativeBalance, transactionCount, viewWord } from "./reads"
import { FakeEvmChain } from "./testing"
import { balanceOfCall } from "./views"

const OWNER = "0x1111111111111111111111111111111111111111"
const SPENDER = "0x3333333333333333333333333333333333333333"
const TOKEN = "0x2222222222222222222222222222222222222222"
const NFT = "0x4444444444444444444444444444444444444444"
const MULTI = "0x5555555555555555555555555555555555555555"
const BLOCK = "0x2a"

function fake(): FakeEvmChain {
  const chain = new FakeEvmChain("base")
  chain.addErc20(TOKEN, { balances: { [OWNER]: 7n }, allowances: { [OWNER]: { [SPENDER]: 3n } } })
  chain.addErc721(NFT, { owners: { "1": OWNER }, interfaces: ["80ac58cd"], operators: [[OWNER, SPENDER]] })
  chain.addErc1155(MULTI, { balances: [[OWNER, 5n, 9n]] })
  return chain
}

describe("state reads at a block", () => {
  test("every helper sends the block it is given, and answers as at the latest block", async () => {
    const chain = fake().setBalance(OWNER, 11n)
    const client = chain.client()

    expect(await nativeBalance(client, OWNER, BLOCK)).toBe(11n)
    expect(await transactionCount(client, OWNER, BLOCK)).toBe(0n)
    expect((await callView(client, TOKEN, balanceOfCall(OWNER), BLOCK)).reverted).toBe(false)
    expect(await viewWord(client, TOKEN, balanceOfCall(OWNER), "the balance", BLOCK)).toBe(7n)
    expect(await erc20Balance(client, TOKEN, OWNER, BLOCK)).toBe(7n)
    expect(await declaredSymbol(client, TOKEN, BLOCK)).toBe("TKN")
    expect(await erc20Allowance(client, TOKEN, OWNER, SPENDER, BLOCK)).toBe(3n)
    expect(await declaresDecimals(client, TOKEN, BLOCK)).toBe(true)
    expect(await nftStandard(client, NFT, BLOCK)).toBe("erc721")
    expect(await erc721Owner(client, NFT, 1n, BLOCK)).toBe(OWNER)
    expect(await operatorApproved(client, NFT, OWNER, SPENDER, BLOCK)).toBe(true)
    expect(await erc1155Balance(client, MULTI, OWNER, 5n, BLOCK)).toBe(9n)

    const blocks = chain.stateBlocks()
    expect(blocks).toHaveLength(12)
    expect(new Set(blocks)).toEqual(new Set([BLOCK]))
  })

  test("without a block every helper reads the latest, as the sends do", async () => {
    const chain = fake()
    const client = chain.client()
    await nativeBalance(client, OWNER)
    await transactionCount(client, OWNER)
    await erc20Balance(client, TOKEN, OWNER)
    await nftStandard(client, NFT)
    await erc1155Balance(client, MULTI, OWNER, 5n)

    expect(new Set(chain.stateBlocks())).toEqual(new Set(["latest"]))
  })
})

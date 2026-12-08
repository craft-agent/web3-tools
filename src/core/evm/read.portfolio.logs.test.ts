import { beforeEach, describe, expect, test } from "bun:test"
import { resetPriceCache } from "../prices/cache"
import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { erc721TransferLog, nativeTransferLog, transferLog } from "./read.fixtures"
import { fund, MAJOR, OWNER, PUBLIC_ENV, SPAM, STABLE, UNLISTED, setupPortfolio } from "./read.portfolio.fixtures"
import { HARDHAT_ADDRESS_1 } from "./testing.sign"

beforeEach(resetPriceCache)

const setup = () => setupPortfolio("ethereum", PUBLIC_ENV)

describe("portfolio: from the Transfer logs", () => {
  test("the contracts that sent tokens to the address in the window, with the coverage, and no index asked", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.blockNumber = 200_000n
    fake.addLog(199_990, transferLog(STABLE, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.addLog(199_995, transferLog(MAJOR, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.addLog(199_996, transferLog(MAJOR, HARDHAT_ADDRESS_1, OWNER, 2n))
    fake.addLog(199_997, transferLog(UNLISTED, OWNER, HARDHAT_ADDRESS_1, 1n))
    fake.addLog(199_998, erc721TransferLog(SPAM, HARDHAT_ADDRESS_1, OWNER, 7n))

    const result = await read({})

    expect(result.source).toBe("transfer_logs")
    expect(result.coverage).toEqual({
      from_block: "150001",
      to_block: "200000",
      complete: true,
      unread_ranges: [],
      stopped: null,
    })
    expect(result.tokens.map((token) => token.address)).toEqual([MAJOR, STABLE])
    expect(result.not_read).toEqual(["nfts"])
    expect(fake.requestsOf("alchemy_getTokenBalances")).toHaveLength(0)
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(10)
  })

  test("a chain's own log of a native transfer is no token: it is not a candidate and balanceOf is not asked of it", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.addLog(199_990, nativeTransferLog(HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.addLog(199_995, transferLog(MAJOR, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.blockNumber = 200_000n

    const result = await read({})

    expect(result.tokens.map((token) => token.address)).toEqual([MAJOR])
    expect(result.not_read).toEqual(["nfts"])
    expect(JSON.stringify(fake.requests).toLowerCase()).not.toContain(
      NATIVE_TRANSFER_LOG_ADDRESS.slice(2).toLowerCase(),
    )
  })

  test("the scan is pinned to the block: its range ends there and every balance is read there", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.addLog(60, transferLog(STABLE, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.addLog(95, transferLog(MAJOR, HARDHAT_ADDRESS_1, OWNER, 1n))

    const result = await read({ block: 90, blocks: 40 })

    expect(result.coverage).toMatchObject({ from_block: "51", to_block: "90" })
    expect(result.tokens.map((token) => token.address)).toEqual([STABLE])
    const [filter] = fake.requestsOf("eth_getLogs")[0] as [{ fromBlock: string; toBlock: string }]
    expect([filter.fromBlock, filter.toBlock]).toEqual(["0x33", "0x5a"])
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a window beyond what 24 requests read is cut, and the coverage names the blocks not read", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.blockNumber = 500_000n
    fake.addLog(499_000, transferLog(STABLE, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.addLog(300_000, transferLog(MAJOR, HARDHAT_ADDRESS_1, OWNER, 1n))

    const result = await read({ blocks: 1_000_000 })

    expect(result.coverage).toEqual({
      from_block: "0",
      to_block: "500000",
      complete: false,
      unread_ranges: [{ from: "0", to: "380000" }],
      stopped: "budget",
    })
    expect(result.tokens.map((token) => token.address)).toEqual([STABLE])
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(24)
  })

  test("a provider that refuses wide ranges is read in smaller ones", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.maxLogRange = 1_000n
    fake.addLog(60, transferLog(STABLE, HARDHAT_ADDRESS_1, OWNER, 1n))

    const result = await read({})

    expect(result.coverage?.complete).toBe(true)
    expect(result.tokens.map((token) => token.address)).toEqual([STABLE])
  })

  test("a failed request keeps the tokens found and names the failure and the blocks not read", async () => {
    const { fake, services, read } = setup()
    fund(fake, services)
    fake.blockNumber = 30_000n
    fake.addLog(29_000, transferLog(STABLE, HARDHAT_ADDRESS_1, OWNER, 1n))
    fake.failLogs(undefined, 1)

    const result = await read({})

    expect(result.tokens.map((token) => token.address)).toEqual([STABLE])
    expect(result.coverage).toMatchObject({
      complete: false,
      unread_ranges: [{ from: "0", to: "25000" }],
      stopped: null,
    })
    expect(result.not_read).toEqual(["nfts", expect.stringContaining("transfer logs: upstream_error")])
  })

  test("more than 500 contracts in the logs are cut at 500", async () => {
    const { fake, services, read } = setup()
    services.coingecko.addCoin("ethereum", { usd: 1 })
    for (let index = 0; index < 510; index++) {
      const token = `0x${(index + 0x10000).toString(16).padStart(40, "0")}`
      fake.addErc20(token, { balances: { [OWNER]: 1n } })
      fake.addLog(90, transferLog(token, HARDHAT_ADDRESS_1, OWNER, 1n))
    }

    const result = await read({})

    expect(result.tokens_more).toBe(true)
    expect(result.tokens).toHaveLength(50)
    expect(result.tokens_omitted).toBe(450)
  })

  test("an address given as an ENS name", async () => {
    const { fake, read } = setup()
    fake.addEnsName("me.eth", OWNER.toLowerCase())
    expect(await read({ address: "me.eth" })).toMatchObject({ address: OWNER, ens: "me.eth", source: "transfer_logs" })
  })
})

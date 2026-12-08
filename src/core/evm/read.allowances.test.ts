import { beforeEach, describe, expect, test } from "bun:test"
import { PERMIT2_ADDRESS } from "../chains/evm"
import { ADMIN_ADDRESS, HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { approvalForAllLog, approvalLog, nftApprovalLog, permit2Log } from "./read.allowances.fixtures"
import { ALL_SOURCES_ENV, setupRead } from "./read.fixtures"
import { PUBLIC_ENV } from "./read.portfolio.fixtures"
import { blockHashOf } from "./testing.shapes"
import { MAX_UINT256 } from "./uint256"

const OWNER = HOLDER_ADDRESS
const ROUTER = IMPLEMENTATION_ADDRESS
const SPENDER = ADMIN_ADDRESS
const NFT = "0x1111111111111111111111111111111111111111"
const MARKET = "0x7777777777777777777777777777777777777777"
const UINT160_MAX = 2n ** 160n - 1n
const UINT48_MAX = 2n ** 48n - 1n

beforeEach(resetVerifiedCache)

function setup(chain = "ethereum") {
  const rig = setupRead(chain, { ...PUBLIC_ENV, ...ALL_SOURCES_ENV })
  return {
    ...rig,
    read: async (args: Record<string, unknown> = {}) =>
      (await rig.call({ method: "allowances", owner: OWNER, ...args })).allowances!,
  }
}

describe("allowances: ERC-20 and operators", () => {
  test("ERC-20 allowances as they stand: limited and unlimited, newest event first, with the token and the verified spender", async () => {
    const { fake, services, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, {
      symbol: "USDT",
      decimals: 6,
      allowances: { [OWNER]: { [ROUTER]: MAX_UINT256, [SPENDER]: 1_500_000n } },
    })
    fake.addLog(40, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, MAX_UINT256))
    fake.addLog(60, approvalLog(TOKEN_ADDRESS, OWNER, SPENDER, 1_500_000n))
    services.sourcify.add(1, ROUTER, { abi: TOKEN_ABI, name: "Router" })

    const result = await read({ block: 90 })

    expect(result).toEqual({
      chain: "ethereum",
      owner: OWNER,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      coverage: { from_block: "0", to_block: "90", complete: true, unread_ranges: [], stopped: null },
      token_approvals: [
        {
          token: { address: TOKEN_ADDRESS, symbol: "USDT", decimals: 6 },
          spender: { address: SPENDER, verified_name: null },
          amount: { raw: "1500000", formatted: "1.5" },
          unlimited: false,
        },
        {
          token: { address: TOKEN_ADDRESS, symbol: "USDT", decimals: 6 },
          spender: { address: ROUTER, verified_name: "Router" },
          amount: { raw: String(MAX_UINT256), formatted: expect.any(String) },
          unlimited: true,
        },
      ],
      operators: [],
      permit2: [],
      omitted: 0,
      cleared: 0,
      not_read: ["nft_single_approvals", `permit2: not deployed on Ethereum at block 90`],
    })
  })

  test("an operator over a whole collection, still approved", async () => {
    const { fake, read } = setup()
    fake.addErc721(NFT, { symbol: "NFT", operators: [[OWNER, MARKET]] })
    fake.addLog(50, approvalForAllLog(NFT, OWNER, MARKET))

    const result = await read()

    expect(result.operators).toEqual([
      { collection: { address: NFT, symbol: "NFT" }, operator: { address: MARKET, verified_name: null } },
    ])
  })

  test("pairs now at 0, revoked or no longer approved are dropped and counted, never listed", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 0n } } })
    fake.addErc721(NFT, {})
    fake.addLog(40, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 100n))
    fake.addLog(50, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 0n))
    fake.addLog(60, approvalForAllLog(NFT, OWNER, MARKET))
    fake.addLog(70, approvalForAllLog(NFT, OWNER, MARKET, false))

    const result = await read()

    expect(result.token_approvals).toEqual([])
    expect(result.operators).toEqual([])
    expect(result.cleared).toBe(2)
  })

  test("an approval of one ERC-721 token has four topics: it is not an allowance, and the result names the gap", async () => {
    const { fake, read } = setup()
    fake.addErc721(NFT, {})
    fake.addLog(50, nftApprovalLog(NFT, OWNER, MARKET, 7n))

    const result = await read()

    expect(result.token_approvals).toEqual([])
    expect(result.cleared).toBe(0)
    expect(result.not_read).toContain("nft_single_approvals")
  })

  test("a pair whose contract does not answer is not cleared: it is named", async () => {
    const { fake, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    fake.addLog(50, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 100n))

    const result = await read()

    expect(result.cleared).toBe(0)
    expect(result.not_read).toContain("1 approvals whose contract did not answer")
  })

  test("only the owner's approvals, and each pair once by its latest event", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 5n }, [SPENDER]: { [ROUTER]: 9n } } })
    fake.addLog(50, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 1n))
    fake.addLog(51, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 5n))
    fake.addLog(52, approvalLog(TOKEN_ADDRESS, SPENDER, ROUTER, 9n))

    const result = await read()

    expect(result.token_approvals.map((approval) => approval.amount.raw)).toEqual(["5"])
  })

  test("every current value is read at the one block", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 5n } } })
    fake.addLog(50, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 5n))
    await read({ block: 90 })
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
    expect(fake.stateBlocks().length).toBeGreaterThanOrEqual(3)
  })
})

describe("allowances: the scan, the caps and the names", () => {
  test("the window is `blocks` back from the block; approvals before it are not found, and the coverage says what was read", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 5n, [SPENDER]: 6n } } })
    fake.addLog(20, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 5n))
    fake.addLog(80, approvalLog(TOKEN_ADDRESS, OWNER, SPENDER, 6n))

    const result = await read({ blocks: 40 })

    expect(result.coverage).toMatchObject({ from_block: "61", to_block: "100", complete: true })
    expect(result.token_approvals.map((approval) => approval.spender.address)).toEqual([SPENDER])
  })

  test("a scan that failed keeps what was read and names the failure and the unread blocks", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 5n } } })
    fake.addLog(80, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 5n))
    fake.failLogs(undefined, 1)

    const result = await read()

    expect(result.coverage.complete).toBe(false)
    expect(result.coverage.unread_ranges.length).toBeGreaterThan(0)
    expect(result.not_read.some((entry) => entry.includes("logs: upstream_error"))).toBe(true)
  })

  test("at most 100 pairs are read, the newest, and the oldest are counted", async () => {
    const { fake, read } = setup()
    const spenders = Array.from({ length: 105 }, (_, index) => `0x${(index + 0x200).toString(16).padStart(40, "0")}`)
    fake.addErc20(TOKEN_ADDRESS, {
      allowances: { [OWNER]: Object.fromEntries(spenders.map((spender) => [spender, 1n])) },
    })
    spenders.forEach((spender, index) =>
      fake.addLog(index % 2 === 0 ? 10 : 90, approvalLog(TOKEN_ADDRESS, OWNER, spender, 1n)),
    )

    const result = await read()

    expect(result.token_approvals).toHaveLength(100)
    expect(result.omitted).toBe(5)
    expect(result.not_read).toContain("verified names of 92 spenders")
  })

  test("the names of the first 8 spenders are looked up, and the rest are named as not looked up", async () => {
    const { fake, services, read } = setup()
    const spenders = Array.from({ length: 10 }, (_, index) => `0x${(index + 0x300).toString(16).padStart(40, "0")}`)
    fake.addErc20(TOKEN_ADDRESS, {
      allowances: { [OWNER]: Object.fromEntries(spenders.map((spender) => [spender, 1n])) },
    })
    spenders.forEach((spender, index) => fake.addLog(50 + index, approvalLog(TOKEN_ADDRESS, OWNER, spender, 1n)))

    const result = await read()

    expect(services.sourcify.requests).toHaveLength(8)
    expect(result.token_approvals).toHaveLength(10)
    expect(result.not_read).toContain("verified names of 2 spenders")
  })

  test("a name lookup that failed is named, and the name is null: never read as an unverified spender", async () => {
    const { fake, services, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { allowances: { [OWNER]: { [ROUTER]: 1n } } })
    fake.addLog(50, approvalLog(TOKEN_ADDRESS, OWNER, ROUTER, 1n))
    services.sourcify.fail(1, ROUTER, 500)

    const result = await read()

    expect(result.token_approvals[0]?.spender.verified_name).toBeNull()
    expect(result.not_read).toContain("verified names of 1 spenders: the lookup failed")
  })

  test("the symbols and decimals of at most 30 tokens are read", async () => {
    const { fake, read } = setup()
    const tokens = Array.from({ length: 31 }, (_, index) => `0x${(index + 0x400).toString(16).padStart(40, "0")}`)
    tokens.forEach((token, index) => {
      fake.addErc20(token, { symbol: `T${index}`, allowances: { [OWNER]: { [ROUTER]: 1n } } })
      fake.addLog(50 + index, approvalLog(token, OWNER, ROUTER, 1n))
    })

    const result = await read()

    expect(result.token_approvals.filter((approval) => approval.token.symbol === null)).toHaveLength(1)
    expect(result.not_read).toContain("symbols and decimals of 1 tokens")
  })

  test("an owner given as an ENS name, and the arguments", async () => {
    const { fake, read, call } = setup()
    fake.addEnsName("me.eth", OWNER.toLowerCase())
    expect(await read({ owner: "me.eth" })).toMatchObject({ owner: OWNER, ens: "me.eth" })
    for (const blocks of [0, 2_000_001, 1.5]) {
      await expect(read({ blocks })).rejects.toMatchObject({ code: "invalid_argument" })
    }
    await expect(call({ method: "allowances" })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("allowances: Permit2", () => {
  const PERMIT2_LOGS = (fake: ReturnType<typeof setup>["fake"]) => {
    fake.addLog(40, permit2Log(PERMIT2_ADDRESS, OWNER, TOKEN_ADDRESS, ROUTER, 1_000n, 2_000n))
    fake.addLog(41, permit2Log(PERMIT2_ADDRESS, OWNER, TOKEN_ADDRESS, SPENDER, UINT160_MAX, UINT48_MAX, true))
    fake.addLog(42, permit2Log(PERMIT2_ADDRESS, OWNER, TOKEN_ADDRESS, MARKET, 7n, 1_000n))
    fake.addLog(43, permit2Log(PERMIT2_ADDRESS, OWNER, TOKEN_ADDRESS, NFT, 0n, 5_000n))
  }

  test("allowances with their expiry judged at the block, unlimited ones marked, expired and zero ones dropped and counted", async () => {
    const { fake, read } = setup()
    fake.addErc20(TOKEN_ADDRESS, { symbol: "USDT", decimals: 3 })
    fake.addPermit2({
      allowances: [
        [OWNER, TOKEN_ADDRESS, ROUTER, 1_000n, 2_000n, 3n],
        [OWNER, TOKEN_ADDRESS, SPENDER, UINT160_MAX, UINT48_MAX],
        [OWNER, TOKEN_ADDRESS, MARKET, 7n, 1_000n],
        [OWNER, TOKEN_ADDRESS, NFT, 0n, 5_000n],
      ],
    })
    PERMIT2_LOGS(fake)

    const result = await read()

    expect(result.permit2).toEqual([
      {
        token: { address: TOKEN_ADDRESS, symbol: "USDT", decimals: 3 },
        spender: { address: SPENDER, verified_name: null },
        amount: { raw: String(UINT160_MAX), formatted: expect.any(String) },
        unlimited: true,
        expiration: String(UINT48_MAX),
        expires_at: null,
        nonce: "0",
      },
      {
        token: { address: TOKEN_ADDRESS, symbol: "USDT", decimals: 3 },
        spender: { address: ROUTER, verified_name: null },
        amount: { raw: "1000", formatted: "1" },
        unlimited: false,
        expiration: "2000",
        expires_at: "1970-01-01T00:33:20Z",
        nonce: "3",
      },
    ])
    expect(result.cleared).toBe(2)
    expect(result.not_read).toEqual(["nft_single_approvals"])
    const logFilters = fake.requestsOf("eth_getLogs").map(([params]) => (params as { address?: string }).address)
    expect(logFilters.filter((address) => address === PERMIT2_ADDRESS)).toHaveLength(1)
  })

  test("Permit2 is checked for code at the block before it is read, and named as not deployed when it has none", async () => {
    const { fake, read } = setup()
    PERMIT2_LOGS(fake)

    const result = await read({ block: 90 })

    expect(result.permit2).toEqual([])
    expect(result.not_read).toContain("permit2: not deployed on Ethereum at block 90")
    expect(fake.requestsOf("eth_getLogs")).toHaveLength(2)
    const [codeRequest] = fake.requestsOf("eth_getCode")
    expect(codeRequest).toEqual([PERMIT2_ADDRESS, "0x5a"])
  })
})

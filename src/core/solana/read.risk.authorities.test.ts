import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { resetPriceCache } from "../prices/cache"
import { configOf, FREEZE_KEY, inArea, MINT, MINT_KEY, OTHER_KEY, setupRisk } from "./read.risk.fixtures"
import { OWNER, STABLE } from "./read.holdings.fixtures"
import { metadataAddress } from "./address"
import { testAddress } from "./testing"

beforeEach(resetPriceCache)

describe("risk: the mint's own authorities", () => {
  test("a mint authority and a freeze authority are high findings, read from the chain with their evidence", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { decimals: 6, supply: 5_000_000n, mintAuthority: MINT_KEY, freezeAuthority: FREEZE_KEY })
    cluster.addMetadata({ mint: MINT, name: "Stable Dollar", symbol: "USDS", tokenStandard: 2 })

    const result = await risk()

    expect(result).toMatchObject({
      chain: "solana",
      token: MINT,
      slot: { slot: "2000", slots: null },
      program: { name: "Token", address: SOLANA_PROGRAMS.tokenProgram },
      name: "Stable Dollar",
      symbol: "USDS",
      decimals: 6,
      supply: { raw: "5000000", formatted: "5" },
      explorer: `https://explorer.solana.com/address/${MINT}`,
    })
    expect(inArea(result, "mint")).toEqual([
      {
        severity: "high",
        area: "mint",
        finding: "new tokens can be minted",
        evidence: { mint_authority: MINT_KEY },
        confidence: "high",
      },
    ])
    expect(inArea(result, "blocklist")).toEqual([
      {
        severity: "high",
        area: "blocklist",
        finding: "any holder's account can be frozen",
        evidence: { freeze_authority: FREEZE_KEY },
        confidence: "high",
      },
    ])
  })

  test("a mint with no authority has a fixed supply and nobody to hold a power", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { supply: 10n })

    const result = await risk()

    expect(inArea(result, "mint")).toEqual([
      {
        severity: "info",
        area: "mint",
        finding: "the supply is fixed",
        evidence: { mint_authority: null },
        confidence: "high",
      },
    ])
    expect(inArea(result, "blocklist")).toEqual([])
    expect(result.controllers).toEqual([
      { role: "mint_authority", address: null, kind: "nobody" },
      { role: "freeze_authority", address: null, kind: "nobody" },
    ])
    expect(result.controllers_omitted).toBe(0)
  })

  test("a price is the token's own, and a devnet mint has none", async () => {
    const { coingecko, cluster, risk } = setupRisk()
    cluster.addMint(MINT)
    coingecko.addToken("solana", MINT, { usd: 2 })
    expect(await risk()).toMatchObject({ price: { status: "priced", usd: "2", source: "CoinGecko" } })

    expect(await risk(MINT, "solana-devnet")).toMatchObject({ chain: "solana-devnet", price: { status: "none" } })
  })

  test("findings come most serious first, then by area, and no sentence names an authority or a role", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: MINT_KEY, freezeAuthority: FREEZE_KEY })
    cluster.addMetadata({ mint: MINT, tokenStandard: 2, updateAuthority: OTHER_KEY })

    const { findings, controllers } = await risk()

    const order = findings.map(({ severity, area }) => `${severity}/${area}`)
    expect(order).toEqual(["high/blocklist", "high/mint", "medium/control", "medium/control", "low/metadata"])
    const roles = controllers.map(({ role }) => role)
    for (const { finding } of findings) {
      expect(finding).not.toMatch(/authority|delegate|_/i)
      for (const role of roles) expect(finding).not.toContain(role)
    }
  })
})

describe("risk: the Token Metadata account", () => {
  test("a mutable account is a low finding and its update authority a controller; an immutable one is info", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT)
    cluster.addMetadata({ mint: MINT, tokenStandard: 2, updateAuthority: OTHER_KEY, isMutable: true })

    const mutable = await risk()
    expect(inArea(mutable, "metadata")).toEqual([
      {
        severity: "low",
        area: "metadata",
        finding: "its name, symbol and image can be changed",
        evidence: { source: "metaplex", update_authority: OTHER_KEY, is_mutable: true },
        confidence: "high",
      },
    ])
    expect(mutable.controllers).toContainEqual({ role: "metadata_update_authority", address: OTHER_KEY, kind: "key" })

    cluster.addMetadata({ mint: MINT, tokenStandard: 2, updateAuthority: OTHER_KEY, isMutable: false })
    const fixed = await risk()
    expect(inArea(fixed, "metadata")).toMatchObject([{ severity: "info", finding: expect.stringContaining("cannot") }])
    expect(fixed.controllers.map(({ role }) => role)).not.toContain("metadata_update_authority")
  })

  test("an account that cannot be read is an unknown and never a finding that there is no metadata", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT)
    cluster.setAccount(metadataAddress(MINT), {
      owner: SOLANA_PROGRAMS.tokenMetadataProgram,
      data: new Uint8Array([4, 1, 2]),
    })

    const result = await risk()

    expect(inArea(result, "metadata")).toEqual([])
    expect(result.name).toBeNull()
    expect(result.unknowns).toContainEqual(expect.stringContaining("Token Metadata account was not read"))
  })
})

describe("risk: reading at one slot", () => {
  test("every request after the first carries the slot of the first answer, and the span is named", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(MINT, { mintAuthority: MINT_KEY })
    cluster.addAssociatedTokenAccount(OWNER, MINT, { amount: 5n })
    cluster.onRequest = () => cluster.advance(1)

    const result = await risk()

    expect(result.slot).toEqual({ slot: "2001", slots: { from: "2001", to: expect.any(String) } })
    expect(cluster.requests.length).toBeGreaterThan(3)
    const [first, ...later] = cluster.requests
    expect(configOf(first?.params).minContextSlot).toBeUndefined()
    for (const request of later) expect(configOf(request.params)).toMatchObject({ minContextSlot: 2001 })
    expect(result.holders?.supply_read_at).toBe("2001")
  })
})

describe("risk: arguments", () => {
  test("a wallet, a token account and an address with no account are no mint, and say a compressed NFT has none", async () => {
    const { cluster, risk } = setupRisk()
    cluster.addMint(STABLE)
    const account = cluster.addAssociatedTokenAccount(OWNER, STABLE)
    for (const address of [OWNER, account, testAddress(99)]) {
      await expect(risk(address)).rejects.toMatchObject({
        code: "invalid_argument",
        message: expect.stringContaining("a compressed NFT or a Core asset has no SPL mint"),
      })
    }
  })

  test("text that is no address, a call without a token and a field of another method are refused", async () => {
    const { call, risk } = setupRisk()
    await expect(risk("not an address")).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(call({ method: "risk" })).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(call({ method: "risk", token: MINT, owner: OWNER })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining("takes no `owner`"),
    })
  })
})

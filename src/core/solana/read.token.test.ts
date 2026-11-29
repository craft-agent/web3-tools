import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { resetPriceCache } from "../prices/cache"
import { metadataAddress } from "./address"
import { fund, MEME, OWNER, setupHoldings, STABLE } from "./read.holdings.fixtures"
import { testAddress } from "./testing"
import type { FakeExtension } from "./testing.cluster"
import { encodeMetadata } from "./testing.cluster.metadata"

beforeEach(resetPriceCache)

const MINT = testAddress(40)
const AUTHORITY = testAddress(41)
const COLLECTION = testAddress(42)

function setup() {
  const rig = setupHoldings()
  fund(rig.cluster)
  return {
    ...rig,
    read: async (token: string, chain = "solana") => (await rig.call({ method: "token", chain, token })).token!,
  }
}

const ownMetadata = (state: Record<string, unknown> = {}): FakeExtension => ({
  extension: "tokenMetadata",
  state: {
    updateAuthority: AUTHORITY,
    mint: MINT,
    name: "Own",
    symbol: "OWN",
    uri: "https://example.invalid/own",
    additionalMetadata: [],
    ...state,
  },
})

describe("token: a Token mint with a Token Metadata account", () => {
  test("its program, decimals, supply, authorities, metadata and price, read at one slot", async () => {
    const { cluster, coingecko, read } = setup()
    cluster.addMint(MINT, { decimals: 6, supply: 1_234_567_890n, mintAuthority: AUTHORITY, freezeAuthority: OWNER })
    cluster.addMetadata({
      mint: MINT,
      name: "Stable Dollar",
      symbol: "USDS",
      uri: "https://example.invalid/usds.json",
      updateAuthority: AUTHORITY,
      isMutable: false,
      tokenStandard: 2,
      collection: { key: COLLECTION, verified: true },
    })
    coingecko.addToken("solana", MINT, { usd: 1 })

    expect(await read(MINT)).toEqual({
      chain: "solana",
      token: MINT,
      slot: { slot: "2000", slots: null },
      program: { name: "Token", address: SOLANA_PROGRAMS.tokenProgram },
      decimals: 6,
      supply: { raw: "1234567890", formatted: "1234.56789" },
      mint_authority: AUTHORITY,
      freeze_authority: OWNER,
      extensions: [],
      extensions_omitted: 0,
      metadata: {
        source: "metaplex",
        name: "Stable Dollar",
        symbol: "USDS",
        uri: "https://example.invalid/usds.json",
        update_authority: AUTHORITY,
        is_mutable: false,
        token_standard: { code: 2, name: "fungible" },
        collection: { key: COLLECTION, verified: true },
      },
      metadata_status: null,
      price: expect.objectContaining({ status: "priced", usd: "1", source: "CoinGecko" }),
      explorer: `https://explorer.solana.com/address/${MINT}`,
      truncated: [],
      not_read: [],
    })
    expect(cluster.requestsOf("getMultipleAccounts")).toHaveLength(1)
  })

  test("a mint that cannot mint or freeze has no authorities, and one Jupiter prices shows its liquidity", async () => {
    const { jupiter, read } = setup()
    jupiter.addToken(MEME, { usdPrice: 0.5, liquidity: 2000 })

    expect(await read(MEME)).toMatchObject({
      mint_authority: null,
      freeze_authority: null,
      price: { status: "priced", source: "Jupiter", liquidity_usd: "2000.00" },
    })
  })

  test("a devnet mint is read and has no price", async () => {
    const { coingecko, read } = setup()
    expect(await read(STABLE, "solana-devnet")).toMatchObject({
      chain: "solana-devnet",
      price: { status: "none" },
      explorer: `https://explorer.solana.com/address/${STABLE}?cluster=devnet`,
    })
    expect(coingecko.requests).toHaveLength(0)
  })
})

describe("token: a Token-2022 mint", () => {
  test("lists its extensions with their state, and takes its metadata from the mint itself", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT, {
      program: SOLANA_PROGRAMS.token2022Program,
      decimals: 9,
      supply: 5n,
      extensions: [
        {
          extension: "transferFeeConfig",
          state: { newerTransferFee: { transferFeeBasisPoints: 50, maximumFee: "1000" } },
        },
        { extension: "nonTransferable" },
        ownMetadata(),
      ],
    })

    expect(await read(MINT)).toMatchObject({
      program: { name: "Token-2022", address: SOLANA_PROGRAMS.token2022Program },
      extensions: [
        { name: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 50, maximumFee: "1000" } } },
        { name: "nonTransferable", state: {} },
        { name: "tokenMetadata", state: expect.objectContaining({ name: "Own" }) },
      ],
      extensions_omitted: 0,
      metadata: {
        source: "token_2022",
        name: "Own",
        symbol: "OWN",
        uri: "https://example.invalid/own",
        update_authority: AUTHORITY,
        is_mutable: true,
        token_standard: null,
        collection: null,
      },
      metadata_status: null,
    })
  })

  test("a metadata without an update authority is immutable", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT, {
      program: SOLANA_PROGRAMS.token2022Program,
      extensions: [ownMetadata({ updateAuthority: null })],
    })
    expect(await read(MINT)).toMatchObject({ metadata: { update_authority: null, is_mutable: false } })
  })

  test("at most 30 extensions are listed, their text is cut to 200 characters and the cuts are named", async () => {
    const { cluster, read } = setup()
    const extensions = Array.from({ length: 33 }, (_, index) => ({
      extension: `ext${index}`,
      state: { note: "n".repeat(250), list: Array.from({ length: 25 }, (_, item) => item) },
    }))
    cluster.addMint(MINT, { program: SOLANA_PROGRAMS.token2022Program, extensions })

    const result = await read(MINT)

    expect(result.extensions).toHaveLength(30)
    expect(result.extensions_omitted).toBe(3)
    expect(result.extensions[0]?.state.note).toBe("n".repeat(200))
    expect((result.extensions[0]?.state.list as number[]).length).toBe(20)
    expect(result.truncated).toContainEqual({ path: "extensions.ext0.note", truncated_from: 250 })
    expect(result.truncated).toContainEqual({ path: "extensions.ext0.list", truncated_from: 25 })
  })

  test("the metadata's text is cut to 200 characters and the cut is named", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT, {
      program: SOLANA_PROGRAMS.token2022Program,
      extensions: [ownMetadata({ uri: "u".repeat(300) })],
    })

    const result = await read(MINT)

    expect(result.metadata?.uri).toBe("u".repeat(200))
    expect(result.truncated).toContainEqual({ path: "metadata.uri", truncated_from: 300 })
  })
})

describe("token: no metadata, and metadata that could not be read", () => {
  test("none: neither a Token Metadata account nor Token-2022 metadata", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT)
    expect(await read(MINT)).toMatchObject({ metadata: null, metadata_status: "none", not_read: [] })

    cluster.addMint(MINT, { program: SOLANA_PROGRAMS.token2022Program, extensions: [{ extension: "metadataPointer" }] })
    expect(await read(MINT)).toMatchObject({ metadata: null, metadata_status: "none" })
  })

  test("not_read: an account at the metadata address that is not Token Metadata's data, and never none", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT)
    const address = cluster.addMetadata({ mint: MINT, tokenStandard: 2 })
    cluster.setAccount(address, { owner: SOLANA_PROGRAMS.tokenMetadataProgram, data: new Uint8Array([4, 1, 2]) })

    expect(await read(MINT)).toMatchObject({
      metadata: null,
      metadata_status: "not_read",
      not_read: [expect.stringContaining("Token Metadata account was not read")],
    })

    cluster.setAccount(address, { lamports: 1_000_000n })
    expect(await read(MINT)).toMatchObject({
      metadata_status: "not_read",
      not_read: [expect.stringContaining("not Token Metadata")],
    })
  })

  test("not_read: a metadata account that names another mint", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT)
    cluster.setAccount(metadataAddress(MINT), {
      owner: SOLANA_PROGRAMS.tokenMetadataProgram,
      data: encodeMetadata({ mint: STABLE, tokenStandard: 2 }),
    })

    expect(await read(MINT)).toMatchObject({
      metadata_status: "not_read",
      not_read: [expect.stringContaining("another mint")],
    })
  })

  test("not_read: Token-2022 metadata of a state nobody can read; a readable Token Metadata account still shows", async () => {
    const { cluster, read } = setup()
    cluster.addMint(MINT, {
      program: SOLANA_PROGRAMS.token2022Program,
      extensions: [{ extension: "tokenMetadata", state: { name: 5 } }],
    })
    expect(await read(MINT)).toMatchObject({
      metadata: null,
      metadata_status: "not_read",
      not_read: [expect.stringContaining("Token-2022 metadata was not read")],
    })

    cluster.addMetadata({ mint: MINT, name: "Meta", symbol: "MTA", tokenStandard: 2 })
    expect(await read(MINT)).toMatchObject({
      metadata: { source: "metaplex", name: "Meta" },
      metadata_status: null,
      not_read: [expect.stringContaining("Token-2022 metadata was not read")],
    })
  })
})

describe("token: an address that is no mint", () => {
  test("a wallet, a token account and an address with no account are invalid_argument, and say a compressed NFT has no mint", async () => {
    const { cluster, read } = setup()
    const account = cluster.addAssociatedTokenAccount(OWNER, STABLE)
    for (const address of [OWNER, account, testAddress(99)]) {
      await expect(read(address)).rejects.toMatchObject({
        code: "invalid_argument",
        message: expect.stringContaining("a compressed NFT or a Core asset has no SPL mint"),
      })
    }
  })

  test("text that is no address is invalid_argument, and so is a call without a token", async () => {
    const { call, read } = setup()
    await expect(read("not an address")).rejects.toMatchObject({ code: "invalid_argument" })
    await expect(call({ method: "token" })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

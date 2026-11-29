import { beforeEach, describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import {
  addressOf,
  AUTHORITY,
  DELEGATE,
  MINT,
  OTHER,
  parsedAccount,
  TOKENS,
  VOTER,
  WALLET,
} from "./read.address.fixtures"
import { FakeSolanaCluster, type FakeParsed } from "./testing.cluster"

const SYSTEM = SOLANA_PROGRAMS.systemProgram

let cluster: FakeSolanaCluster

beforeEach(() => {
  cluster = new FakeSolanaCluster()
})

const address = (of: string) => addressOf(cluster, of)

const parsed = (at: string, owner: string, space: number, data: FakeParsed) =>
  parsedAccount(cluster, at, owner, space, data)

describe("address: the facts of a kind", () => {
  test("token account: mint, owner, amount with decimals, delegate and its amount, state and extensions", async () => {
    cluster.addMint(MINT, { decimals: 6, program: SOLANA_PROGRAMS.token2022Program })
    cluster.addTokenAccount(TOKENS, MINT, WALLET, {
      amount: 1_500_000n,
      delegate: DELEGATE,
      delegatedAmount: 250_000n,
      state: "frozen",
      extensions: [{ extension: "immutableOwner" }],
    })

    const result = await address(TOKENS)

    expect(result).toMatchObject({
      kind: "token_account",
      owner: { address: SOLANA_PROGRAMS.token2022Program, name: "Token-2022 Program" },
      space: 170,
    })
    expect(result.facts).toEqual({
      mint: MINT,
      owner: WALLET,
      amount: "1.5",
      raw_amount: "1500000",
      decimals: 6,
      delegate: DELEGATE,
      delegated_amount: "0.25",
      state: "frozen",
      close_authority: null,
      extensions: ["immutableOwner"],
    })
  })

  test("token account: the close authority where the node parses one", async () => {
    parsed(TOKENS, SOLANA_PROGRAMS.tokenProgram, 165, {
      program: "spl-token",
      type: "account",
      info: {
        mint: MINT,
        owner: WALLET,
        state: "initialized",
        isNative: false,
        tokenAmount: { amount: "7", decimals: 0, uiAmount: 7, uiAmountString: "7" },
        closeAuthority: AUTHORITY,
      },
    })

    expect((await address(TOKENS)).facts).toMatchObject({ amount: "7", delegate: null, close_authority: AUTHORITY })
  })

  test("mint: decimals, supply, authorities and extensions", async () => {
    cluster.addMint(MINT, {
      decimals: 6,
      supply: 1_000_000_000n,
      mintAuthority: AUTHORITY,
      freezeAuthority: null,
      program: SOLANA_PROGRAMS.token2022Program,
      extensions: [{ extension: "transferFeeConfig", state: {} }],
    })

    const result = await address(MINT)

    expect(result.kind).toBe("mint")
    expect(result.facts).toEqual({
      decimals: 6,
      supply: "1000",
      raw_supply: "1000000000",
      mint_authority: AUTHORITY,
      freeze_authority: null,
      extensions: ["transferFeeConfig"],
    })
  })

  test("nonce: authority, stored blockhash and the fee per signature", async () => {
    const blockhash = cluster.latestBlockhash
    parsed(OTHER, SYSTEM, 80, {
      program: "nonce",
      type: "initialized",
      info: { authority: AUTHORITY, blockhash, feeCalculator: { lamportsPerSignature: "5000" } },
    })

    const result = await address(OTHER)

    expect(result.kind).toBe("nonce")
    expect(result.facts).toEqual({
      authority: AUTHORITY,
      blockhash,
      fee_per_signature_lamports: "5000",
      fee_per_signature: "0.000005 SOL",
    })
  })

  test("stake: staker, withdrawer, the vote account it delegates to, the stake and the epoch it activated", async () => {
    parsed(OTHER, SOLANA_PROGRAMS.stakeProgram, 200, {
      program: "stake",
      type: "delegated",
      info: {
        meta: { authorized: { staker: AUTHORITY, withdrawer: DELEGATE }, rentExemptReserve: "2282880" },
        stake: {
          delegation: {
            voter: VOTER,
            stake: "2000000000",
            activationEpoch: "750",
            deactivationEpoch: "18446744073709551615",
          },
        },
      },
    })

    const result = await address(OTHER)

    expect(result.kind).toBe("stake")
    expect(result.facts).toEqual({
      state: "delegated",
      staker: AUTHORITY,
      withdrawer: DELEGATE,
      vote_account: VOTER,
      stake: "2 SOL",
      stake_lamports: "2000000000",
      activation_epoch: "750",
    })
  })

  test("stake that is not delegated has no vote account or stake", async () => {
    parsed(OTHER, SOLANA_PROGRAMS.stakeProgram, 200, {
      program: "stake",
      type: "initialized",
      info: { meta: { authorized: { staker: AUTHORITY, withdrawer: AUTHORITY } } },
    })

    expect((await address(OTHER)).facts).toMatchObject({ state: "initialized", vote_account: null, stake: null })
  })

  test("lookup table: authority, how many addresses and when it was deactivated", async () => {
    const info = (deactivationSlot: string) => ({
      addresses: [WALLET, OTHER, MINT],
      authority: AUTHORITY,
      deactivationSlot,
      lastExtendedSlot: "1",
      lastExtendedSlotStartIndex: 0,
    })
    parsed(OTHER, SOLANA_PROGRAMS.addressLookupTableProgram, 152, {
      program: "address-lookup-table",
      type: "lookupTable",
      info: info("18446744073709551615"),
    })
    parsed(TOKENS, SOLANA_PROGRAMS.addressLookupTableProgram, 88, {
      program: "address-lookup-table",
      type: "lookupTable",
      info: info("12345"),
    })

    const active = await address(OTHER)
    expect(active.kind).toBe("lookup_table")
    expect(active.facts).toEqual({ authority: AUTHORITY, addresses: 3, deactivation_slot: null })
    expect((await address(TOKENS)).facts).toMatchObject({ deactivation_slot: "12345" })
  })

  test("data the node did not parse, or parsed in another shape, has no facts and says so", async () => {
    cluster.setAccount(OTHER, { owner: SOLANA_PROGRAMS.stakeProgram, space: 200 })
    parsed(TOKENS, SOLANA_PROGRAMS.stakeProgram, 200, { program: "stake", type: "delegated", info: {} })
    parsed(WALLET, SYSTEM, 80, { program: "nonce", type: "uninitialized", info: {} })

    const unparsed = await address(OTHER)
    expect(unparsed).toMatchObject({ kind: "stake", facts: null })
    expect(unparsed.not_read).toContainEqual(expect.stringContaining("did not parse"))
    const odd = await address(TOKENS)
    expect(odd.facts).toBeNull()
    expect(odd.not_read).toContainEqual(expect.stringContaining("not in the shape"))
    const uninitialized = await address(WALLET)
    expect(uninitialized).toMatchObject({ kind: "nonce", facts: null })
    expect(uninitialized.not_read).toContainEqual(expect.stringContaining("not in the shape"))
  })
})

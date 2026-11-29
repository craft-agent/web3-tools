import { describe, expect, test } from "bun:test"
import { SOLANA_PROGRAMS } from "../chains/solana"
import { decodeKnown } from "./decode.known"
import { borsh, writeBorsh as w } from "./idl.borsh.fixtures"
import { revoke, transferChecked } from "./instructions"
import { testAddress } from "./testing"

const TOKEN = SOLANA_PROGRAMS.tokenProgram
const TOKEN_2022 = SOLANA_PROGRAMS.token2022Program
const A = testAddress(1)
const B = testAddress(2)

/** Token instruction data: the one-byte tag, then the fields. */
function token(tag: number, ...fields: Uint8Array[]): Uint8Array {
  return borsh(w.u8(tag), ...fields)
}

function some(address: string): Uint8Array {
  return borsh(w.u8(1), w.pubkey(address))
}

describe("Token and Token-2022: the base set", () => {
  test("decodes the TransferChecked and Revoke the package builds, under both programs", () => {
    for (const program of [TOKEN, TOKEN_2022]) {
      const transfer = transferChecked(
        program,
        testAddress(3),
        testAddress(4),
        testAddress(5),
        testAddress(6),
        2_500_000n,
        6,
      )
      const revoked = revoke(program, testAddress(3), testAddress(6))

      expect(decodeKnown(program, transfer.data)).toMatchObject({
        name: "TransferChecked",
        args: { amount: "2500000", decimals: 6 },
        roles: ["source", "mint", "destination", "authority"],
        rest: "multisig_signer",
      })
      expect(decodeKnown(program, revoked.data)).toMatchObject({ name: "Revoke", args: {}, roles: ["source", "owner"] })
    }
  })

  test("decodes the amount instructions: Transfer, MintTo, Burn and the checked forms", () => {
    expect(decodeKnown(TOKEN, token(3, w.u64(5n)))).toMatchObject({
      name: "Transfer",
      args: { amount: "5" },
      roles: ["source", "destination", "authority"],
    })
    expect(decodeKnown(TOKEN, token(7, w.u64(6n)))).toMatchObject({ name: "MintTo", args: { amount: "6" } })
    expect(decodeKnown(TOKEN, token(8, w.u64(7n)))).toMatchObject({ name: "Burn", args: { amount: "7" } })
    expect(decodeKnown(TOKEN, token(14, w.u64(8n), w.u8(9)))).toMatchObject({
      name: "MintToChecked",
      args: { amount: "8", decimals: 9 },
    })
    expect(decodeKnown(TOKEN, token(15, w.u64(2n ** 64n - 1n), w.u8(0)))).toMatchObject({
      name: "BurnChecked",
      args: { amount: "18446744073709551615", decimals: 0 },
    })
  })

  test("decodes the instructions with no arguments by name: accounts to close, freeze and thaw, SyncNative", () => {
    expect(decodeKnown(TOKEN, token(9))).toMatchObject({
      name: "CloseAccount",
      roles: ["account", "destination", "owner"],
    })
    expect(decodeKnown(TOKEN, token(10))).toMatchObject({
      name: "FreezeAccount",
      roles: ["account", "mint", "freeze_authority"],
    })
    expect(decodeKnown(TOKEN, token(11))?.name).toBe("ThawAccount")
    expect(decodeKnown(TOKEN, token(17))).toMatchObject({ name: "SyncNative", args: {}, roles: ["account"] })
    expect(decodeKnown(TOKEN, token(22))?.name).toBe("InitializeImmutableOwner")
  })

  test("warns on Approve and ApproveChecked: a delegate may move the amount", () => {
    const approve = decodeKnown(TOKEN, token(4, w.u64(100n)))
    const checked = decodeKnown(TOKEN_2022, token(13, w.u64(100n), w.u8(6)))

    expect(approve).toMatchObject({ name: "Approve", args: { amount: "100" }, roles: ["source", "delegate", "owner"] })
    expect(approve?.warning).toContain("delegate move up to the amount")
    expect(checked).toMatchObject({
      name: "ApproveChecked",
      args: { amount: "100", decimals: 6 },
      roles: ["source", "mint", "delegate", "owner"],
    })
    expect(checked?.warning).toContain("delegate move up to the amount")
  })

  test("decodes SetAuthority with its authority type and new authority, and warns", () => {
    const set = decodeKnown(TOKEN, token(6, w.u8(2), some(A)))
    const clear = decodeKnown(TOKEN, token(6, w.u8(0), w.u8(0)))
    const unknown = decodeKnown(TOKEN_2022, token(6, w.u8(77), w.u8(0)))

    expect(set).toMatchObject({ name: "SetAuthority", args: { authority_type: "AccountOwner", new_authority: A } })
    expect(set?.warning).toContain("Hands over control")
    expect(clear?.args).toEqual({ authority_type: "MintTokens", new_authority: null })
    expect(clear?.warning).toBeDefined()
    expect(unknown?.args).toEqual({ authority_type: "Unknown(77)", new_authority: null })
  })

  test("decodes the initializers", () => {
    expect(decodeKnown(TOKEN, token(0, w.u8(6), w.pubkey(A), some(B)))).toMatchObject({
      name: "InitializeMint",
      args: { decimals: 6, mint_authority: A, freeze_authority: B },
    })
    expect(decodeKnown(TOKEN, token(20, w.u8(9), w.pubkey(A), w.u8(0)))).toMatchObject({
      name: "InitializeMint2",
      args: { decimals: 9, mint_authority: A, freeze_authority: null },
    })
    expect(decodeKnown(TOKEN, token(16, w.pubkey(A)))).toMatchObject({ name: "InitializeAccount2", args: { owner: A } })
    expect(decodeKnown(TOKEN, token(18, w.pubkey(A)))).toMatchObject({ name: "InitializeAccount3", args: { owner: A } })
    expect(decodeKnown(TOKEN, token(2, w.u8(2)))).toMatchObject({ name: "InitializeMultisig", args: { m: 2 } })
  })

  test("decodes GetAccountDataSize's extension types, AmountToUiAmount and UiAmountToAmount", () => {
    expect(decodeKnown(TOKEN_2022, token(21, w.u16(1), w.u16(14)))?.args).toEqual({ extension_types: [1, 14] })
    expect(decodeKnown(TOKEN_2022, token(21, Uint8Array.of(1)))?.error).toContain("an extension type")
    expect(decodeKnown(TOKEN, token(23, w.u64(4n)))?.args).toEqual({ amount: "4" })
    expect(decodeKnown(TOKEN, token(24, new TextEncoder().encode("1.5")))).toMatchObject({
      name: "UiAmountToAmount",
      args: { ui_amount: "1.5" },
    })
  })

  test("says what is wrong with data of the wrong length, and never throws", () => {
    const short = decodeKnown(TOKEN, token(12, w.u64(5n)))

    expect(short).toMatchObject({ name: "TransferChecked", args: null })
    expect(short?.error).toContain("the decimals")
    expect(decodeKnown(TOKEN, token(3, Uint8Array.of(1, 2)))?.error).toContain("the amount")
    expect(decodeKnown(TOKEN, token(6, w.u8(2), Uint8Array.of(5)))?.error).toContain("tag of the new authority is 5")
    expect(decodeKnown(TOKEN, token(6))?.error).toContain("authority type")
  })

  test("leaves empty data and a tag it does not know to others", () => {
    expect(decodeKnown(TOKEN, new Uint8Array())).toBeUndefined()
    expect(decodeKnown(TOKEN_2022, token(200))).toBeUndefined()
  })
})

describe("Token-2022: instructions past the base set", () => {
  test.each([
    [26, "TransferFeeExtension"],
    [27, "ConfidentialTransferExtension"],
    [28, "DefaultAccountStateExtension"],
    [30, "MemoTransferExtension"],
    [33, "InterestBearingMintExtension"],
    [34, "CpiGuardExtension"],
    [36, "TransferHookExtension"],
    [37, "ConfidentialTransferFeeExtension"],
    [39, "MetadataPointerExtension"],
    [40, "GroupPointerExtension"],
    [41, "GroupMemberPointerExtension"],
    [42, "ConfidentialMintBurnExtension"],
    [43, "ScaledUiAmountExtension"],
    [44, "PausableExtension"],
    [46, "PermissionedBurnExtension"],
  ])("names tag %i as the group %s and shows the instruction inside it", (tag, name) => {
    const decoded = decodeKnown(TOKEN_2022, token(tag, w.u8(3), new Uint8Array(40)))

    expect(decoded).toMatchObject({ name, args: { extension_instruction: 3 } })
    expect(decoded?.note).toContain("not decoded")
  })

  test("decodes InitializePermanentDelegate and warns that the delegate can move any holder's tokens", () => {
    const decoded = decodeKnown(TOKEN_2022, token(35, w.pubkey(A)))

    expect(decoded).toMatchObject({ name: "InitializePermanentDelegate", args: { delegate: A }, roles: ["mint"] })
    expect(decoded?.warning).toContain("transfer or burn the tokens of any holder")
  })

  test("decodes the others that have arguments, and names Batch without its instructions", () => {
    expect(decodeKnown(TOKEN_2022, token(25, some(A)))?.args).toEqual({ close_authority: A })
    expect(decodeKnown(TOKEN_2022, token(29, w.u16(7)))).toMatchObject({
      name: "Reallocate",
      args: { extension_types: [7] },
    })
    expect(decodeKnown(TOKEN_2022, token(45, w.u8(1), w.u64(12n)))).toMatchObject({
      name: "UnwrapLamports",
      args: { amount: "12" },
    })
    expect(decodeKnown(TOKEN_2022, token(45, w.u8(0)))?.args).toEqual({ amount: null })
    expect(decodeKnown(TOKEN_2022, token(31))?.name).toBe("CreateNativeMint")
    expect(decodeKnown(TOKEN_2022, token(32))?.name).toBe("InitializeNonTransferableMint")
    expect(decodeKnown(TOKEN_2022, token(38))?.name).toBe("WithdrawExcessLamports")
    expect(decodeKnown(TOKEN_2022, token(255, new Uint8Array(9)))).toMatchObject({
      name: "Batch",
      args: { batched_bytes: 9 },
    })
  })

  test("is not Token's: the legacy Token program has none of them", () => {
    for (const tag of [25, 26, 35, 44, 255])
      expect(decodeKnown(TOKEN, token(tag, w.u8(0), new Uint8Array(40)))).toBeUndefined()
  })

  test("reports an extension group with no sub-instruction tag as an error", () => {
    expect(decodeKnown(TOKEN_2022, token(26))?.error).toContain("extension instruction's tag")
  })
})

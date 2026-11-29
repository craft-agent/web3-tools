import type { Cursor } from "./decode.known.cursor"
import type { KnownSpec } from "./decode.known.spec"

const MULTISIG_SIGNER = "multisig_signer"

const APPROVE_WARNING =
  "Lets the delegate move up to the amount from the source account until the approval is revoked or used up."
const SET_AUTHORITY_WARNING =
  "Hands over control: the new authority holds the power the authority type names, and with no new authority nobody does."
const PERMANENT_DELEGATE_WARNING =
  "The permanent delegate can transfer or burn the tokens of any holder of this mint, with no approval from them."
const EXTENSION_NOTE = "The arguments of the extension's instruction are not decoded; its tag is shown."

/** The authority types of `SetAuthority`, by number (token-2022 `AuthorityType`, `interface/src/instruction.rs`). */
const AUTHORITY_TYPES = [
  "MintTokens",
  "FreezeAccount",
  "AccountOwner",
  "CloseAccount",
  "TransferFeeConfig",
  "WithheldWithdraw",
  "CloseMint",
  "InterestRate",
  "PermanentDelegate",
  "ConfidentialTransferMint",
  "TransferHookProgramId",
  "ConfidentialTransferFeeConfig",
  "MetadataPointer",
  "GroupPointer",
  "GroupMemberPointer",
  "ScaledUiAmount",
  "Pause",
  "PermissionedBurn",
] as const

/** The instructions only Token-2022 has: from this tag on. */
export const FIRST_TOKEN_2022_TAG = 25

function authorityType(cursor: Cursor): string {
  const tag = cursor.u8("the authority type")
  return AUTHORITY_TYPES[tag] ?? `Unknown(${tag})`
}

/** The extension types a list of u16 names, as numbers; the program lists them as 2-byte values. */
function extensionTypes(cursor: Cursor): number[] {
  const types: number[] = []
  while (cursor.remaining > 0) types.push(cursor.u16("an extension type"))
  return types
}

function amountOf(cursor: Cursor) {
  return { amount: cursor.u64("the amount") }
}

function amountAndDecimals(cursor: Cursor) {
  return { amount: cursor.u64("the amount"), decimals: cursor.u8("the decimals") }
}

function mintInit(cursor: Cursor) {
  return {
    decimals: cursor.u8("the decimals"),
    mint_authority: cursor.pubkey("the mint authority"),
    freeze_authority: cursor.optionalPubkey("the freeze authority"),
  }
}

/** An extension group of Token-2022: it names the group and shows the one-byte tag of the instruction inside it. */
function extension(name: string): KnownSpec {
  return {
    name,
    roles: [],
    args: (c) => ({ extension_instruction: c.u8("the extension instruction's tag") }),
    note: EXTENSION_NOTE,
  }
}

/**
 * The instructions of the Token and Token-2022 programs by their one-byte tag, as `TokenInstruction` numbers them
 * (`solana-program/token-2022`, `interface/src/instruction.rs` @ bc43ebc). Tags from 25 are Token-2022's only.
 */
export const TOKEN_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  0: { name: "InitializeMint", roles: ["mint", "rent_sysvar"], args: mintInit },
  1: { name: "InitializeAccount", roles: ["account", "mint", "owner", "rent_sysvar"] },
  2: {
    name: "InitializeMultisig",
    roles: ["multisig", "rent_sysvar"],
    rest: MULTISIG_SIGNER,
    args: (c) => ({ m: c.u8("m") }),
  },
  3: { name: "Transfer", roles: ["source", "destination", "authority"], rest: MULTISIG_SIGNER, args: amountOf },
  4: {
    name: "Approve",
    roles: ["source", "delegate", "owner"],
    rest: MULTISIG_SIGNER,
    args: amountOf,
    warning: APPROVE_WARNING,
  },
  5: { name: "Revoke", roles: ["source", "owner"], rest: MULTISIG_SIGNER },
  6: {
    name: "SetAuthority",
    roles: ["account", "current_authority"],
    rest: MULTISIG_SIGNER,
    args: (c) => ({ authority_type: authorityType(c), new_authority: c.optionalPubkey("the new authority") }),
    warning: SET_AUTHORITY_WARNING,
  },
  7: { name: "MintTo", roles: ["mint", "destination", "mint_authority"], rest: MULTISIG_SIGNER, args: amountOf },
  8: { name: "Burn", roles: ["source", "mint", "authority"], rest: MULTISIG_SIGNER, args: amountOf },
  9: { name: "CloseAccount", roles: ["account", "destination", "owner"], rest: MULTISIG_SIGNER },
  10: { name: "FreezeAccount", roles: ["account", "mint", "freeze_authority"], rest: MULTISIG_SIGNER },
  11: { name: "ThawAccount", roles: ["account", "mint", "freeze_authority"], rest: MULTISIG_SIGNER },
  12: {
    name: "TransferChecked",
    roles: ["source", "mint", "destination", "authority"],
    rest: MULTISIG_SIGNER,
    args: amountAndDecimals,
  },
  13: {
    name: "ApproveChecked",
    roles: ["source", "mint", "delegate", "owner"],
    rest: MULTISIG_SIGNER,
    args: amountAndDecimals,
    warning: APPROVE_WARNING,
  },
  14: {
    name: "MintToChecked",
    roles: ["mint", "destination", "mint_authority"],
    rest: MULTISIG_SIGNER,
    args: amountAndDecimals,
  },
  15: { name: "BurnChecked", roles: ["source", "mint", "authority"], rest: MULTISIG_SIGNER, args: amountAndDecimals },
  16: {
    name: "InitializeAccount2",
    roles: ["account", "mint", "rent_sysvar"],
    args: (c) => ({ owner: c.pubkey("the owner") }),
  },
  17: { name: "SyncNative", roles: ["account"] },
  18: { name: "InitializeAccount3", roles: ["account", "mint"], args: (c) => ({ owner: c.pubkey("the owner") }) },
  19: { name: "InitializeMultisig2", roles: ["multisig"], rest: MULTISIG_SIGNER, args: (c) => ({ m: c.u8("m") }) },
  20: { name: "InitializeMint2", roles: ["mint"], args: mintInit },
  21: { name: "GetAccountDataSize", roles: ["mint"], args: (c) => ({ extension_types: extensionTypes(c) }) },
  22: { name: "InitializeImmutableOwner", roles: ["account"] },
  23: { name: "AmountToUiAmount", roles: ["mint"], args: amountOf },
  24: {
    name: "UiAmountToAmount",
    roles: ["mint"],
    args: (c) => ({ ui_amount: c.restText("the amount", "ui_amount") }),
  },
  25: {
    name: "InitializeMintCloseAuthority",
    roles: ["mint"],
    args: (c) => ({ close_authority: c.optionalPubkey("the close authority") }),
  },
  26: extension("TransferFeeExtension"),
  27: extension("ConfidentialTransferExtension"),
  28: extension("DefaultAccountStateExtension"),
  29: {
    name: "Reallocate",
    roles: ["account", "payer", "system_program", "owner"],
    rest: MULTISIG_SIGNER,
    args: (c) => ({ extension_types: extensionTypes(c) }),
  },
  30: extension("MemoTransferExtension"),
  31: { name: "CreateNativeMint", roles: ["payer", "native_mint", "system_program"] },
  32: { name: "InitializeNonTransferableMint", roles: ["mint"] },
  33: extension("InterestBearingMintExtension"),
  34: extension("CpiGuardExtension"),
  35: {
    name: "InitializePermanentDelegate",
    roles: ["mint"],
    args: (c) => ({ delegate: c.pubkey("the delegate") }),
    warning: PERMANENT_DELEGATE_WARNING,
  },
  36: extension("TransferHookExtension"),
  37: extension("ConfidentialTransferFeeExtension"),
  38: { name: "WithdrawExcessLamports", roles: ["source", "destination", "authority"], rest: MULTISIG_SIGNER },
  39: extension("MetadataPointerExtension"),
  40: extension("GroupPointerExtension"),
  41: extension("GroupMemberPointerExtension"),
  42: extension("ConfidentialMintBurnExtension"),
  43: extension("ScaledUiAmountExtension"),
  44: extension("PausableExtension"),
  45: {
    name: "UnwrapLamports",
    roles: ["source", "destination", "authority"],
    rest: MULTISIG_SIGNER,
    args: (c) => ({ amount: c.optionalU64("the amount") }),
  },
  46: extension("PermissionedBurnExtension"),
  255: {
    name: "Batch",
    roles: [],
    args: (c) => ({ batched_bytes: c.rest().length }),
    note: "The instructions inside the batch are not decoded.",
  },
}

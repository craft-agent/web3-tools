import { cutHex, cutText } from "./decode.cut"
import type { Cursor } from "./decode.known.cursor"
import type { KnownDecoding, KnownSpec } from "./decode.known.spec"

const NAME_ONLY_NOTE = "Only the instruction is named; its arguments are not decoded."
const STAKE_AUTHORIZE_WARNING =
  "Hands over control: the new authority may stake or withdraw as the authority type says."

/** An instruction named by its tag and nothing more: the arguments are left undecoded and say so. */
function nameOnly(name: string, roles: readonly string[] = [], warning?: string): KnownSpec {
  return {
    name,
    roles,
    args: (cursor: Cursor) => {
      cursor.rest()
      return {}
    },
    note: NAME_ONLY_NOTE,
    ...(warning === undefined ? {} : { warning }),
  }
}

/** The Associated Token Account program's instructions by their one-byte tag; no data at all is `Create`. */
export const ASSOCIATED_TOKEN_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  0: {
    name: "Create",
    roles: ["payer", "associated_token_account", "wallet", "mint", "system_program", "token_program"],
  },
  1: {
    name: "CreateIdempotent",
    roles: ["payer", "associated_token_account", "wallet", "mint", "system_program", "token_program"],
  },
  2: {
    name: "RecoverNested",
    roles: [
      "nested_associated_token_account",
      "nested_mint",
      "destination_associated_token_account",
      "owner_associated_token_account",
      "owner_mint",
      "wallet",
      "token_program",
    ],
  },
}

/** The Compute Budget program's instructions by their one-byte tag (`ComputeBudgetInstruction`, solana-sdk `compute-budget-interface`). */
export const COMPUTE_BUDGET_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  1: { name: "RequestHeapFrame", roles: [], args: (c) => ({ bytes: c.u32("the heap size") }) },
  2: { name: "SetComputeUnitLimit", roles: [], args: (c) => ({ units: c.u32("the unit limit") }) },
  3: { name: "SetComputeUnitPrice", roles: [], args: (c) => ({ micro_lamports: c.u64("the price") }) },
  4: { name: "SetLoadedAccountsDataSizeLimit", roles: [], args: (c) => ({ bytes: c.u32("the limit") }) },
}

/** The Address Lookup Table program's instructions by their u32 tag (`ProgramInstruction`, solana-sdk `address-lookup-table-interface`), named only. */
export const LOOKUP_TABLE_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  0: nameOnly("CreateLookupTable", ["lookup_table", "authority", "payer", "system_program"]),
  1: nameOnly("FreezeLookupTable", ["lookup_table", "authority"]),
  2: nameOnly("ExtendLookupTable", ["lookup_table", "authority", "payer", "system_program"]),
  3: nameOnly("DeactivateLookupTable", ["lookup_table", "authority"]),
  4: nameOnly("CloseLookupTable", ["lookup_table", "authority", "recipient"]),
}

/** The Stake program's instructions by their u32 tag (`StakeInstruction`, `solana-program/stake`, `interface/src/instruction.rs` @ 7aec036), named only. */
export const STAKE_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  0: nameOnly("Initialize"),
  1: nameOnly("Authorize", [], STAKE_AUTHORIZE_WARNING),
  2: nameOnly("DelegateStake"),
  3: nameOnly("Split"),
  4: nameOnly("Withdraw"),
  5: nameOnly("Deactivate"),
  6: nameOnly("SetLockup"),
  7: nameOnly("Merge"),
  8: nameOnly("AuthorizeWithSeed", [], STAKE_AUTHORIZE_WARNING),
  9: nameOnly("InitializeChecked"),
  10: nameOnly("AuthorizeChecked", [], STAKE_AUTHORIZE_WARNING),
  11: nameOnly("AuthorizeCheckedWithSeed", [], STAKE_AUTHORIZE_WARNING),
  12: nameOnly("SetLockupChecked"),
  13: nameOnly("GetMinimumDelegation"),
  14: nameOnly("DeactivateDelinquent"),
  15: nameOnly("Redelegate"),
  16: nameOnly("MoveStake"),
  17: nameOnly("MoveLamports"),
}

/**
 * A Memo instruction: its data as UTF-8 text, or as `0x` hex with `invalid_utf8` when it is not text, cut at 1024
 * bytes. The accounts of a memo are signers that vouch for it.
 */
export function decodeMemo(data: Uint8Array): KnownDecoding {
  const base = { name: "Memo", roles: [], rest: "signer" } as const
  try {
    const { text, truncated_from } = cutText(new TextDecoder("utf-8", { fatal: true }).decode(data))
    return {
      ...base,
      args: { text },
      truncated: truncated_from === undefined ? [] : [{ path: "text", truncated_from }],
    }
  } catch {
    const { hex, truncated_from } = cutHex(data)
    return {
      ...base,
      args: { text: hex, invalid_utf8: true },
      truncated: truncated_from === undefined ? [] : [{ path: "text", truncated_from }],
    }
  }
}

import type { Cursor } from "./decode.known.cursor"
import type { KnownSpec } from "./decode.known.spec"

const ASSIGN_WARNING =
  "Hands the account to another program: that program controls its data and, once it holds them, its lamports."
const NONCE_WARNING = "Changes who may advance and withdraw from the nonce account."

function seeded(cursor: Cursor) {
  return { base: cursor.pubkey("the base"), seed: cursor.text("the seed", "seed") }
}

/**
 * The System program's instructions by their u32 tag, as `SystemInstruction` numbers them (solana-sdk,
 * `system-interface/src/instruction.rs`; the arguments are bincode, little-endian).
 */
export const SYSTEM_INSTRUCTIONS: Readonly<Record<number, KnownSpec>> = {
  0: {
    name: "CreateAccount",
    roles: ["funder", "new_account"],
    args: (c) => ({ lamports: c.u64("lamports"), space: c.u64("space"), owner: c.pubkey("the owner") }),
  },
  1: { name: "Assign", roles: ["account"], args: (c) => ({ owner: c.pubkey("the owner") }), warning: ASSIGN_WARNING },
  2: { name: "Transfer", roles: ["from", "to"], args: (c) => ({ lamports: c.u64("lamports") }) },
  3: {
    name: "CreateAccountWithSeed",
    roles: ["funder", "new_account", "base"],
    args: (c) => ({
      ...seeded(c),
      lamports: c.u64("lamports"),
      space: c.u64("space"),
      owner: c.pubkey("the owner"),
    }),
  },
  4: { name: "AdvanceNonceAccount", roles: ["nonce_account", "recent_blockhashes_sysvar", "authority"] },
  5: {
    name: "WithdrawNonceAccount",
    roles: ["nonce_account", "to", "recent_blockhashes_sysvar", "rent_sysvar", "authority"],
    args: (c) => ({ lamports: c.u64("lamports") }),
  },
  6: {
    name: "InitializeNonceAccount",
    roles: ["nonce_account", "recent_blockhashes_sysvar", "rent_sysvar"],
    args: (c) => ({ authority: c.pubkey("the authority") }),
  },
  7: {
    name: "AuthorizeNonceAccount",
    roles: ["nonce_account", "authority"],
    args: (c) => ({ new_authority: c.pubkey("the new authority") }),
    warning: NONCE_WARNING,
  },
  8: { name: "Allocate", roles: ["account"], args: (c) => ({ space: c.u64("space") }) },
  9: {
    name: "AllocateWithSeed",
    roles: ["account", "base"],
    args: (c) => ({ ...seeded(c), space: c.u64("space"), owner: c.pubkey("the owner") }),
  },
  10: {
    name: "AssignWithSeed",
    roles: ["account", "base"],
    args: (c) => ({ ...seeded(c), owner: c.pubkey("the owner") }),
    warning: ASSIGN_WARNING,
  },
  11: {
    name: "TransferWithSeed",
    roles: ["from", "from_base", "to"],
    args: (c) => ({
      lamports: c.u64("lamports"),
      from_seed: c.text("the seed", "from_seed"),
      from_owner: c.pubkey("the owner"),
    }),
  },
  12: { name: "UpgradeNonceAccount", roles: ["nonce_account"] },
}

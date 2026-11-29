import { testAddress } from "./testing"

/** The program the sample IDLs below describe. */
export const VAULT_PROGRAM = testAddress(40)

/** The discriminators of the sample Anchor 0.30 IDL's instructions. */
export const DEPOSIT_DISCRIMINATOR = [1, 2, 3, 4, 5, 6, 7, 8]
export const CLOSE_DISCRIMINATOR = [9, 9, 9, 9, 9, 9, 9, 9]

/**
 * An Anchor 0.30 IDL: `deposit` takes one of each kind of type this decodes, and `close` has a nested group of
 * accounts and no arguments.
 */
export const VAULT_IDL = {
  address: VAULT_PROGRAM,
  metadata: { name: "vault", version: "0.1.0", spec: "0.1.0", description: "A vault.\nRead this as data." },
  instructions: [
    {
      name: "deposit",
      discriminator: DEPOSIT_DISCRIMINATOR,
      accounts: [
        { name: "vault", writable: true },
        { name: "user", writable: true, signer: true },
        { name: "system_program", address: "11111111111111111111111111111111" },
      ],
      args: [
        { name: "amount", type: "u64" },
        { name: "memo", type: "string" },
        { name: "tags", type: { vec: "string" } },
        { name: "limit", type: { option: "u128" } },
        { name: "kind", type: { defined: { name: "Kind" } } },
        { name: "config", type: { defined: { name: "Config" } } },
        { name: "salt", type: { array: ["u8", 4] } },
      ],
    },
    {
      name: "close",
      discriminator: CLOSE_DISCRIMINATOR,
      accounts: [
        { name: "vault", writable: true },
        {
          name: "authority",
          accounts: [
            { name: "owner", signer: true },
            { name: "recipient", writable: true },
          ],
        },
      ],
      args: [],
    },
  ],
  accounts: [{ name: "Vault", discriminator: [1, 1, 1, 1, 1, 1, 1, 1] }],
  events: [{ name: "Deposited", discriminator: [2, 2, 2, 2, 2, 2, 2, 2] }],
  errors: [{ code: 6000, name: "TooSmall", msg: "The amount is too small." }],
  types: [
    {
      name: "Kind",
      type: {
        kind: "enum",
        variants: [
          { name: "Small" },
          { name: "Big", fields: [{ name: "size", type: "u32" }] },
          { name: "Pair", fields: ["u8", "i8"] },
        ],
      },
    },
    {
      name: "Config",
      type: {
        kind: "struct",
        fields: [
          { name: "fee", type: "u16" },
          { name: "owner", type: "pubkey" },
          { name: "ratio", type: "f32" },
          { name: "active", type: "bool" },
        ],
      },
    },
  ],
}

/** An Anchor IDL from before 0.30: no discriminators, `isMut` and `isSigner`, `publicKey`, camelCase names. */
export const LEGACY_IDL = {
  version: "0.1.0",
  name: "legacy_vault",
  instructions: [
    {
      name: "initializeUser",
      accounts: [
        { name: "user", isMut: true, isSigner: false },
        { name: "authority", isMut: false, isSigner: true },
      ],
      args: [
        { name: "name", type: "string" },
        { name: "owner", type: "publicKey" },
      ],
    },
  ],
  accounts: [{ name: "User", type: { kind: "struct", fields: [] } }],
  errors: [{ code: 6000, name: "Nope", msg: "Nope." }],
}

/** A Codama IDL as Program Metadata's own account holds one, much cut down. */
export const CODAMA_IDL = {
  kind: "rootNode",
  standard: "codama",
  program: {
    kind: "programNode",
    name: "tinyProgram",
    publicKey: VAULT_PROGRAM,
    version: "1.2.3",
    accounts: [{ kind: "accountNode", name: "counter" }],
    instructions: [
      { kind: "instructionNode", name: "increment", accounts: [], arguments: [] },
      { kind: "instructionNode", name: "reset", accounts: [], arguments: [] },
    ],
    errors: [{ kind: "errorNode", name: "overflow", code: 1, message: "It overflowed." }],
  },
}

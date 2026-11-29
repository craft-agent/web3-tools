import { z } from "zod"

/** The fields of `call`, `storage` and `logs`, which `web3_evm_read` adds to its own (`chain`, `address`, `block` and `limit` are shared, and are among its own). */
export const contractInput = {
  function: z
    .string()
    .optional()
    .describe(
      "call only (needed): a signature such as `transfer(address,uint256)` or `balanceOf(address owner) view returns (uint256)` (anything with `(`), or the name of a function of the verified ABI, an overload chosen by the number of `args`.",
    ),
  args: z
    .array(z.unknown())
    .optional()
    .describe(
      "call only: the arguments as a JSON list, default []: integers as decimal strings, 0x hex or safe numbers, addresses, bytes as 0x hex, arrays as lists, tuples as lists or objects keyed by component name.",
    ),
  from: z.string().optional().describe("call only: the address the call is simulated from; default none."),
  value: z
    .string()
    .optional()
    .describe(
      "call only: the native coin sent with the simulated call, as a decimal string in whole units such as 0.5; never more precise than the coin.",
    ),
  slot: z
    .string()
    .optional()
    .describe(
      "storage only: a decimal number, 0x hex of at most 32 bytes, eip1967.implementation, eip1967.admin, eip1967.beacon, zos.implementation, zos.admin, or a variable name of the verified source's storage layout (the implementation's for a proxy); leave it out to list the layout.",
    ),
  event: z
    .string()
    .optional()
    .describe(
      "logs only: the event to read, as a signature such as `Transfer(address indexed from, address indexed to, uint256 value)` or as its topic0 hash; default every event.",
    ),
  from_block: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("logs only: the first block, a number; default 999 blocks before `to_block`. At most 50000 blocks."),
  to_block: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("logs only: the last block, a number; default the latest block, which is read once."),
}

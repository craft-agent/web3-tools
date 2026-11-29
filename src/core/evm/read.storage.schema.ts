import { z } from "zod"
import type { AbiOrigin } from "./proxy"
import { pinnedBlockSchema } from "./read.schemas.shared"

const variableSchema = z.object({
  name: z.string().describe("The variable's name (data, chosen by the author)."),
  type: z.string().describe("Its type as the compiler names it, such as uint256 or mapping(address => uint256)."),
  offset: z.number().int().describe("The byte the value starts at inside its slot, from the low end; 0 unless packed."),
})

/** The `storage` result of `web3_evm_read`. */
export const storageSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The contract's address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  block: pinnedBlockSchema.describe("The one block the slot was read at."),
  slot: z
    .string()
    .nullable()
    .describe(
      "The slot that was read, as 0x and 64 hex digits; null when no `slot` was given and the layout is listed.",
    ),
  raw: z.string().nullable().describe("The 32-byte word in that slot; null when no slot was read."),
  variable: variableSchema
    .nullable()
    .describe(
      "The variable of the verified storage layout the slot was named by; null for a number, hex or named slot.",
    ),
  value: z
    .unknown()
    .describe(
      "The variable's value decoded by its type: an address, a flag, an integer as a decimal string, 0x hex for bytesN and bytes, text for a string; a dynamic array gives its length. null when it is not decoded (see note).",
    ),
  truncated_from: z
    .number()
    .int()
    .optional()
    .describe("A string or bytes value longer than 1024 bytes was cut: its length in bytes."),
  invalid_utf8: z.boolean().optional().describe("A string whose bytes are not UTF-8: `value` is its bytes as 0x hex."),
  note: z
    .string()
    .nullable()
    .describe(
      "Why value is null where a variable was read (`elements are not derived` for a mapping, an array's elements or a struct: the raw word is returned), or why there is no layout.",
    ),
  layout: z
    .object({
      origin: z
        .enum(["contract", "implementation"] satisfies AbiOrigin[])
        .describe("Whose layout it is: for a proxy, the implementation's."),
      variables: z
        .array(variableSchema.extend({ slot: z.string().describe("The slot as a decimal number.") }))
        .describe("The state variables in layout order, at most 80."),
      variables_omitted: z.number().int().describe("Variables beyond the 80 listed."),
    })
    .nullable()
    .optional()
    .describe(
      "Only without `slot`: the verified storage layout, or null when there is none (note says why: not verified, the source published none, or the lookup failed).",
    ),
})

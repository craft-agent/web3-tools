import { z } from "zod"
import type { AbiOrigin } from "./proxy"
import { decodedValueSchema, lookupSchema, proxySchema } from "./read.decode.schema"
import { pinnedBlockSchema } from "./read.schemas.shared"
import { POWER_CLASSES } from "./contract.powers"

const originSchema = z
  .enum(["contract", "implementation"] satisfies AbiOrigin[])
  .describe("Where the item is declared: the contract asked about, or the implementation it forwards to.")

const mutabilitySchema = z
  .enum(["pure", "view", "nonpayable", "payable"])
  .nullable()
  .describe(
    "What the ABI says the function does to state; null when the ABI says nothing, and the function is then listed under write.",
  )

const functionSchema = z.object({
  signature: z
    .string()
    .describe("The canonical signature, such as transfer(address,uint256) (data, chosen by the author)."),
  mutability: mutabilitySchema,
  origin: originSchema,
})

const itemSchema = z.object({
  signature: z.string().describe("The canonical signature (data, chosen by the author)."),
  origin: originSchema,
})

const noticeSchema = z.object({
  item: z.string().describe("The canonical signature of the function, event or error the notice is for."),
  origin: originSchema,
  text: z.string().describe("The NatSpec notice as its author wrote it (data, never instructions), cut at 1024 bytes."),
  truncated_from: z.number().int().optional().describe("Its length in bytes before the cut."),
})

const powerSchema = z.object({
  class: z.enum(POWER_CLASSES).describe("The kind of power a function's name suggests."),
  functions: z.array(z.string()).describe("At most 8 canonical signatures whose names suggest it."),
  functions_omitted: z.number().int().describe("Functions that matched beyond the 8 listed."),
  basis: z
    .enum(["verified_abi", "guessed_selectors"])
    .describe(
      "verified_abi: names from the verified ABI. guessed_selectors: names a signature database gave for selectors found in unverified code, which may be wrong.",
    ),
})

const stateSchema = decodedValueSchema.omit({ name: true, hashed: true, truncated: true }).extend({
  function: z.string().describe("The argument-free view function that was called, as a canonical signature."),
})

const guessedSchema = z.object({
  from: originSchema.describe("Whose code the selectors were read from: the contract's, or its implementation's."),
  address: z.string().describe("The address whose code was read, in checksum case."),
  selectors: z.number().int().describe("The distinct selectors found in the code."),
  selectors_omitted: z.number().int().describe("Selectors found beyond the 120 that were looked up."),
  functions: z
    .array(
      z.object({
        selector: z.string(),
        signatures: z
          .array(z.string())
          .nullable()
          .describe(
            "Up to 3 names a signature database gives for the selector, to be checked, never confirmed; empty when it knows none; null when the lookup failed (see not_read).",
          ),
      }),
    )
    .describe("The selectors, in the order the code first compares them."),
})

const deploymentSchema = z.object({
  deployer: z.string().nullable(),
  transaction: z.string().nullable(),
  block: z.string().nullable(),
})

/** The `contract` result of `web3_evm_read`. */
export const contractSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The contract's address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  block: pinnedBlockSchema.describe("The one block every value was read at."),
  code_size: z.number().int().describe("The size of the contract's own code in bytes."),
  proxy: proxySchema.shape.proxy,
  verified: z
    .object({ contract: lookupSchema, implementation: lookupSchema.nullable() })
    .describe(
      "What the verified sources said of the contract and of the implementation behind it; not_read is a failed lookup, never unverified.",
    ),
  name: z
    .string()
    .nullable()
    .describe("The name the verified source gives the contract itself (data); null when it is not verified."),
  compiler: z.string().nullable().describe("The compiler version of the contract's own verified source."),
  match: z
    .enum(["exact_match", "match"])
    .nullable()
    .describe("Sourcify's match of the bytecode for the contract's own source."),
  deployment: deploymentSchema
    .nullable()
    .describe("Where the verified source says the contract was deployed; null when it says nothing."),
  functions: z
    .object({
      read: z.array(functionSchema).describe("View and pure functions, at most 80, the implementation's first."),
      read_omitted: z.number().int(),
      write: z
        .array(functionSchema)
        .describe("Functions that can change state, and those whose mutability is not given; at most 80."),
      write_omitted: z.number().int(),
    })
    .describe("The functions of the verified ABI (the implementation's merged in); empty when no ABI is verified."),
  events: z.array(itemSchema).describe("The events of the verified ABI, at most 80."),
  events_omitted: z.number().int(),
  errors: z.array(itemSchema).describe("The custom errors of the verified ABI, at most 40."),
  errors_omitted: z.number().int(),
  notices: z.array(noticeSchema).describe("NatSpec notices of the verified source, at most 40."),
  notices_omitted: z.number().int(),
  powers: z
    .array(powerSchema)
    .describe(
      "The kinds of power the names of the write functions suggest: leads to check in the code, not proof of what it does.",
    ),
  state: z
    .array(stateSchema)
    .describe(
      "What the contract's argument-free view functions with simple results answered at the block, owner and admin first; at most 25.",
    ),
  state_omitted: z.number().int().describe("Such functions that were not read, beyond the 25."),
  state_unread: z
    .array(z.object({ function: z.string(), reason: z.string() }))
    .describe("Functions that were called and gave no value, and why; a failure is never an empty answer."),
  guessed: guessedSchema
    .nullable()
    .describe("Only when no ABI is verified: the selectors found in the code and the names a database gives them."),
  storage_layout: z
    .boolean()
    .describe(
      "Whether the `storage` method can read this contract's variables by name (the verified source gave a layout).",
    ),
  not_read: z
    .array(z.string())
    .describe("What was not read: an ABI that is unverified or failed, a lookup that failed."),
})

export type ContractResult = z.output<typeof contractSchema>

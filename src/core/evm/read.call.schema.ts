import { z } from "zod"
import { decodedValueSchema, revertSchema, signaturesSchema } from "./read.decode.schema"
import { pinnedBlockSchema } from "./read.schemas.shared"

/** The `call` result of `web3_evm_read`. */
export const callSchema = z.object({
  chain: z.string().describe("The chain's key."),
  address: z.string().describe("The contract's address, in checksum case."),
  ens: z.string().nullable().describe("The normalized ENS name `address` was given as; null for an address."),
  block: pinnedBlockSchema.describe("The one block the call was simulated at."),
  function: z.string().describe("The function that was called, as its canonical signature."),
  abi: z
    .enum(["given", "verified"])
    .describe("given: the signature came from the caller; verified: it was found by name in the verified ABI."),
  mutability: z
    .enum(["pure", "view", "nonpayable", "payable"])
    .nullable()
    .describe(
      "What the signature or the ABI says the function does to state; null when it says nothing. A nonpayable or payable function was only simulated: the result is what it would do at this block, not what a transaction would do later.",
    ),
  from: z.string().nullable().describe("The sender the call was simulated from; null when none was given."),
  value: z
    .string()
    .nullable()
    .describe("The native amount the call was simulated with, with its symbol; null when none was given."),
  status: z
    .enum(["success", "reverted"])
    .describe("Whether the simulated call returned or reverted. Nothing was signed or sent."),
  returns: z
    .array(decodedValueSchema)
    .nullable()
    .describe(
      "The values returned, decoded with the function's declared outputs; null when it declares none or they do not decode (see returns_raw).",
    ),
  returns_raw: z
    .string()
    .nullable()
    .describe("The returned bytes as 0x hex, cut at 1024 bytes, where `returns` is null on success; null otherwise."),
  truncated_from: z.number().int().optional().describe("returns_raw was cut: its length in bytes."),
  revert: revertSchema
    .nullable()
    .describe("A revert: how its data decoded (a reason, a panic, a custom error); null when the node gave no data."),
  signatures: signaturesSchema.describe(
    "Whether Sourcify's signature database was needed to name a revert, and answered.",
  ),
  note: z
    .string()
    .nullable()
    .describe(
      "What to know of the answer: a revert without data, or a return that does not decode as the declared outputs.",
    ),
})

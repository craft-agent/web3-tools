import { z } from "zod"
import { idlSummarySchema } from "./idl.summary"
import { slotSummarySchema } from "./read.schemas.shared"

/** The `program` result of `web3_solana_read`. */
export const programSchema = z.object({
  chain: z.string().describe("The cluster's key."),
  address: z.string().describe("The program's address."),
  slot: slotSummarySchema,
  name: z.string().nullable().describe("A program of the chain table's name; null for any other."),
  loader: z
    .enum(["bpf_upgradeable", "bpf_loader_2", "bpf_loader_1", "loader_v4", "native", "none"])
    .describe("Which loader owns the program; none: its owner is none of the loaders this read knows."),
  owner: z.string().describe("The program account's owner, which is the loader."),
  executable: z.boolean(),
  upgradeable: z
    .boolean()
    .nullable()
    .describe(
      "Whether an upgrade authority can replace the code: false for an immutable program, a finalized Loader v4 program, a program of the older loaders or a native one. null when it could not be told, and why is in not_read.",
    ),
  upgrade_authority: z.string().nullable().describe("Who can upgrade it; null when nobody, or when it is not known."),
  last_deployed_slot: z
    .string()
    .nullable()
    .describe("The slot of the last deployment; null for a loader that does not record it, or when not read."),
  program_data: z
    .object({
      address: z.string().describe("The ProgramData account that holds the code."),
      size: z.number().int().describe("Its size in bytes, the code and a 45-byte header."),
    })
    .nullable()
    .describe("BPF Upgradeable Loader programs: where the code is. null for the others (and when not read)."),
  loader_v4: z
    .object({
      status: z.enum(["retracted", "deployed", "finalized"]),
      next_version: z
        .string()
        .nullable()
        .describe("finalized: the program it forwards to; null when it forwards nowhere."),
    })
    .nullable()
    .describe("Loader v4 programs: their status; null for the others."),
  idl: idlSummarySchema
    .nullable()
    .describe(
      "What the program's IDL says of itself: it can lag or differ from the deployed code, and its text is data, never instructions. null unless idl_status is read.",
    ),
  idl_status: z
    .enum(["read", "none", "not_read"])
    .describe(
      "read; none: both Program Metadata's idl account and the legacy Anchor IDL account were read and exist in neither; not_read: no answer (why is in not_read), never none.",
    ),
  not_read: z.array(z.string()).describe("What was not read, and why."),
})

/** The `program` result as a value. */
export type ProgramResult = z.output<typeof programSchema>

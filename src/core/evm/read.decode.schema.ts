import { z } from "zod"

const cutSchema = z.object({
  path: z.string().describe("Where the cut part sits inside the value, such as `[1].memo`."),
  truncated_from: z.number().int().describe("The part's length in bytes before it was cut."),
})

/** One decoded parameter of a call, a log or a revert. */
export const decodedValueSchema = z.object({
  name: z.string().nullable().describe("The parameter's name; null when the ABI gives none."),
  type: z.string().describe("The canonical type, such as uint256 or (address,uint256)[]."),
  value: z
    .unknown()
    .describe(
      "The value as JSON: integers as decimal strings, addresses checksummed, bytes as 0x hex, tuples as objects keyed by name (lists when unnamed).",
    ),
  hashed: z.boolean().optional().describe("true for an indexed string, bytes, array or tuple: value is its hash."),
  invalid_utf8: z
    .union([z.literal(true), z.array(z.object({ path: z.string() }))])
    .optional()
    .describe(
      "true for a string whose bytes are not UTF-8: value is its bytes as 0x hex. For a tuple or array, where such strings sit inside it (each shown as hex).",
    ),
  truncated_from: z
    .number()
    .int()
    .optional()
    .describe("A string or bytes value cut to 1024 bytes: its length in bytes before the cut."),
  truncated: z.array(cutSchema).optional().describe("Parts nested inside the value that were cut to 1024 bytes."),
})

const noticeSchema = z
  .object({
    text: z.string().describe("The NatSpec notice as its author wrote it (data), cut at 1024 bytes."),
    truncated_from: z.number().int().optional().describe("Its length in bytes before the cut."),
  })
  .nullable()
  .describe("The contract author's NatSpec notice for the item; null when it has none.")

const trailingSchema = z
  .object({
    length: z.number().int().describe("The number of bytes after the arguments."),
    data: z.string().describe("Those bytes as 0x hex, cut at 1024 bytes."),
    truncated_from: z.number().int().optional().describe("Their length in bytes before the cut."),
  })
  .optional()
  .describe(
    "Bytes after the ABI-encoded arguments, such as an ERC-2771 sender or an ERC-8021 attribution suffix: data, not an argument.",
  )

const SOURCES = ["verified", "known", "guessed", "unknown"] as const
const ORIGINS = ["contract", "implementation"] as const

const sourceSchema = z
  .enum(SOURCES)
  .describe(
    "verified: the contract's verified ABI; known: a standard interface; guessed: names from the signature database, to be checked; unknown: nothing matched.",
  )

const originSchema = z
  .enum(ORIGINS)
  .optional()
  .describe("verified: the contract asked about or the implementation it forwards to.")

const guessedSchema = z.object({
  name: z.string(),
  signature: z.string().describe("The name as the database holds it, without parameter names."),
  inputs: z.array(decodedValueSchema),
  trailing: trailingSchema,
  indexed_assumed: z
    .boolean()
    .optional()
    .describe("A guessed event: the first fields were taken as the indexed ones, since a signature does not say."),
})

/** How a call or a log was decoded; the decoding of a transaction's data is the same. */
export const decodingSchema = z.object({
  source: sourceSchema,
  selector: z.string().nullable().optional().describe("A call's 4-byte selector; null for data shorter than that."),
  topic: z.string().optional().describe("A log's first topic."),
  origin: originSchema,
  name: z.string().optional().describe("verified or known: the function or event."),
  signature: z.string().optional().describe("verified or known: its canonical signature."),
  inputs: z
    .array(decodedValueSchema)
    .nullable()
    .optional()
    .describe(
      "verified or known: its decoded parameters; null when the item matches but the data does not decode as it.",
    ),
  trailing: trailingSchema,
  notice: noticeSchema.optional(),
  candidates: z.array(guessedSchema).optional().describe("guessed: up to 3 names that decode the data."),
  candidates_dropped: z
    .number()
    .int()
    .optional()
    .describe("guessed or unknown: names the database offered that did not parse, had another hash or did not decode."),
  candidates_omitted: z.number().int().optional().describe("guessed or unknown: valid names beyond the 3 listed."),
})

/** How revert data was decoded. */
export const revertSchema = z.object({
  source: sourceSchema,
  kind: z.enum(["empty", "error", "panic", "custom", "unknown"]).describe("What the revert data is."),
  selector: z.string().nullable().describe("The first 4 bytes of the data; null for less."),
  message: z.string().nullable().optional().describe("error: the reason; null when it does not decode."),
  invalid_utf8: z.boolean().optional().describe("error: the reason is not UTF-8, and message is its bytes as 0x hex."),
  truncated_from: z.number().int().optional().describe("error or unknown: the length in bytes before the cut."),
  code: z.string().nullable().optional().describe("panic: the code as hex; null when it does not decode."),
  meaning: z.string().nullable().optional().describe("panic: what Solidity means by the code."),
  name: z.string().optional().describe("custom: the error."),
  signature: z.string().optional().describe("custom: its canonical signature."),
  origin: originSchema,
  notice: noticeSchema.optional(),
  args: z
    .array(decodedValueSchema)
    .nullable()
    .optional()
    .describe("custom: its arguments; null when they do not decode."),
  candidates: z
    .array(z.object({ name: z.string(), signature: z.string(), args: z.array(decodedValueSchema) }))
    .optional()
    .describe("guessed: up to 3 names that decode the data."),
  candidates_dropped: z.number().int().optional(),
  candidates_omitted: z.number().int().optional(),
  data: z.string().optional().describe("unknown: the data, cut at 1024 bytes."),
})

/** What a lookup of verified sources said: whether the contract is verified, by whom, or what failed. */
export const lookupSchema = z.object({
  status: z.enum(["verified", "unverified", "not_read"]).describe("not_read is no answer: a source failed."),
  source: z.enum(["sourcify", "etherscan"]).optional().describe("verified: who verified it."),
  name: z.string().nullable().optional().describe("verified: the contract's name."),
  compiler: z.string().nullable().optional().describe("verified: the compiler version."),
  match: z.enum(["exact_match", "match"]).nullable().optional().describe("verified: Sourcify's bytecode match."),
  abi_items_dropped: z
    .number()
    .int()
    .optional()
    .describe("verified: malformed functions, events or errors the source returned, which this read did not cover."),
  checked: z.array(z.string()).optional().describe("unverified: the sources that said so."),
  unchecked: z
    .array(z.object({ source: z.string(), reason: z.string() }))
    .optional()
    .describe("unverified: the sources that were not asked, and why."),
  failures: z
    .array(z.object({ source: z.string(), reason: z.string() }))
    .optional()
    .describe("not_read: the sources that failed."),
})

/** What an address holds at a block, and the proxy pattern a contract follows. */
export const proxySchema = z.object({
  kind: z.enum(["account", "delegated_account", "contract"]).describe("What the address holds."),
  code_size: z.number().int().describe("The size of its code in bytes."),
  delegate_to: z.string().optional().describe("delegated_account: the address its EIP-7702 delegation names."),
  proxy: z
    .object({
      type: z.enum(["eip1167", "eip1967", "eip1967_beacon", "zos"]),
      implementation: z.string().nullable().describe("Where it forwards; null when a beacon does not say."),
      beacon: z.string().optional(),
      admin: z.string().nullable().optional(),
    })
    .nullable()
    .describe("The proxy pattern the contract follows; null for none."),
})

/** One EIP-7702 authorization, with the warning that signing it hands the account's code to the delegate. */
export const authorizationSchema = z.object({
  chain_id: z.string().describe("The chain the authorization is for; 0 means any."),
  delegate: z.string().describe("The address whose code the signer's account would run."),
  nonce: z.string(),
  warning: z.string(),
})

const transactionSchema = z.object({
  type: z.enum(["legacy", "eip2930", "eip1559", "eip4844", "eip7702"]),
  chain_id: z.string().nullable().describe("null for a legacy transaction without replay protection."),
  nonce: z.string(),
  to: z.string().nullable().describe("null when the transaction creates a contract."),
  value: z.string().describe("In wei, as digits."),
  gas_limit: z.string(),
  gas_price: z.string().nullable().describe("legacy and eip2930 transactions."),
  max_fee_per_gas: z.string().nullable(),
  max_priority_fee_per_gas: z.string().nullable(),
  data_bytes: z.number().int().describe("The length of the data."),
  call: decodingSchema.nullable().describe("The data as a call; null when it holds none."),
  authorizations: z.array(authorizationSchema).optional().describe("eip7702: the delegations the transaction sets."),
  signed: z.boolean().describe("Whether it carries a signature; the signature itself is never returned."),
  from: z.string().nullable().describe("The sender recovered from the signature; null when unsigned."),
})

/** Whether Sourcify's signature database was needed and answered. */
export const signaturesSchema = z
  .enum(["read", "not_read", "not_needed"])
  .describe("Sourcify's signature database: read, not_read (it failed: no negative answer) or not_needed.")

/** The `decode` result of `web3_evm_read`. */
export const decodeSchema = z.object({
  kind: z.enum(["call", "log", "transaction", "error"]).describe("What the bytes were taken for."),
  chain: z.string().nullable().describe("The chain whose state was read; null when none was."),
  block: z
    .object({ number: z.string(), hash: z.string() })
    .nullable()
    .describe("The one block the proxy slots were read at; null when none was."),
  to: z
    .object({ address: z.string(), ens: z.string().nullable() })
    .nullable()
    .describe("The contract whose ABI decodes the data, and the ENS name it was given as."),
  abi: z
    .object({ contract: lookupSchema, implementation: lookupSchema.nullable() })
    .nullable()
    .describe("What the verified sources said of the contract and of the implementation it forwards to."),
  proxy: proxySchema.nullable().describe("What the contract is at the block, and the proxy it follows."),
  call: decodingSchema.optional().describe("call: how the calldata decoded."),
  log: decodingSchema.optional().describe("log: how the log decoded."),
  error: revertSchema.optional().describe("error: how the revert data decoded."),
  transaction: transactionSchema.optional().describe("transaction: the raw transaction."),
  signatures: signaturesSchema,
})

import type { DecodedRevert } from "./abi.revert"
import type { Notice, SourceDeps } from "./abi.sources.types"
import type { DecodedValue, TrailingBytes } from "./abi.types"
import type { AbiOrigin, MergedAbiItem } from "./proxy"

/** Whether the signature database was needed and answered: `not_needed` when the verified ABI or a known standard decoded it. */
export type SignatureStatus = "read" | "not_read" | "not_needed"

/** What the decode is given: the ABI of the contract (verified items, from `resolveContractAbi`) and the means to reach the services. */
export type DecodeContext = {
  abi?: readonly MergedAbiItem[]
  deps?: SourceDeps
}

/** A NatSpec notice, as the author wrote it (cut at 1024 bytes, with the length it had). */
export type NoticeText = Omit<Notice, "item">

/** One name the signature database offered, decoded; the fields of a guessed event are marked `indexed_assumed`. */
export type GuessedItem = {
  name: string
  signature: string
  inputs: DecodedValue[]
  /** A call's bytes after its arguments, when it has some. */
  trailing?: TrailingBytes
  /** An event's `indexed` marks are not in its signature: the first fields were taken as the indexed ones. */
  indexed_assumed?: true
}

/**
 * How a call or a log was decoded. `verified` and `known` name the one item that matched; `inputs` is `null` when
 * the item matched but the data does not decode as it (and no guess is tried). `guessed` lists up to 3 candidates
 * from the signature database, each decoded. `unknown` names nothing.
 */
export type Decoding = {
  source: "verified" | "known" | "guessed" | "unknown"
  /** A call's 4-byte selector; `null` for data shorter than that. */
  selector?: string | null
  /** A log's first topic. */
  topic?: string
  origin?: AbiOrigin
  name?: string
  signature?: string
  inputs?: DecodedValue[] | null
  /** A call's bytes after its arguments (an ERC-2771 sender, an ERC-8021 suffix), when it has some. */
  trailing?: TrailingBytes
  notice?: NoticeText | null
  candidates?: GuessedItem[]
  /** Names the database offered that were dropped: unparsable, with another hash, or not decoding the data. */
  candidates_dropped?: number
  /** Valid names beyond the 3 kept. */
  candidates_omitted?: number
}

/** How revert data was decoded; `kind` says what it is and the other fields are those of that kind. */
export type RevertDecoding = {
  source: "verified" | "known" | "guessed" | "unknown"
  kind: DecodedRevert["kind"]
  selector: string | null
  /** `error`: the reason; `null` when the data does not decode as `Error(string)`. */
  message?: string | null
  /** `error`: the reason is not UTF-8, and `message` is its bytes as hex. */
  invalid_utf8?: true
  truncated_from?: number
  /** `panic`: the code as hex, and what Solidity means by it; `null` when the data does not decode. */
  code?: string | null
  meaning?: string | null
  /** `custom`: the error and its arguments (`null` when the data does not decode as it). */
  name?: string
  signature?: string
  origin?: AbiOrigin
  notice?: NoticeText | null
  args?: DecodedValue[] | null
  candidates?: { name: string; signature: string; args: DecodedValue[] }[]
  candidates_dropped?: number
  candidates_omitted?: number
  /** `unknown`: the data, cut at 1024 bytes. */
  data?: string
}

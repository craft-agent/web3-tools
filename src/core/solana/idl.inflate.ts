import { gunzipSync, inflateSync } from "node:zlib"
import { IdlUnreadable } from "./idl.types"

const BYTES_PER_MIB = 1024 * 1024

/** The most bytes an IDL may be once inflated; a stream that would pass it is not read. */
export const MAX_IDL_BYTES = 2 * BYTES_PER_MIB

/** How an IDL's bytes are compressed. */
export type IdlCompression = "none" | "gzip" | "zlib"

function tooLarge(): IdlUnreadable {
  return new IdlUnreadable(
    `The IDL is larger than ${MAX_IDL_BYTES / BYTES_PER_MIB} MiB once inflated, so it is not read.`,
  )
}

/**
 * `bytes` inflated, the output bounded to 2 MiB as it is made, so a stream that would give more is stopped. A stream
 * that gives more, and one that does not inflate at all, are `IdlUnreadable` saying which.
 */
export function inflateBounded(bytes: Uint8Array, compression: IdlCompression): Uint8Array {
  if (compression === "none") {
    if (bytes.length > MAX_IDL_BYTES) throw tooLarge()
    return bytes
  }
  try {
    const options = { maxOutputLength: MAX_IDL_BYTES }
    return compression === "gzip" ? gunzipSync(bytes, options) : inflateSync(bytes, options)
  } catch (error) {
    if (error instanceof RangeError) throw tooLarge()
    throw new IdlUnreadable(`The IDL's ${compression} data does not inflate.`)
  }
}

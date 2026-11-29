import { ToolError } from "../errors"

/** The longest a failure's message is quoted in `not_read`. */
const MAX_REASON_CHARS = 300

/**
 * Whether `error` is a read of the cluster that failed (the cluster or the network, or its limit), which a result
 * reports as not read, as opposed to a call that is itself wrong or a bug, which fails the call. A cancellation is
 * neither: it is not a `ToolError`.
 */
export function isFailedRead(error: unknown): error is ToolError {
  return error instanceof ToolError && (error.code === "upstream_error" || error.code === "rate_limited")
}

/** What a failed read said, cut to 300 characters, for `not_read`. */
export function failureReason(error: ToolError): string {
  return error.message.slice(0, MAX_REASON_CHARS)
}

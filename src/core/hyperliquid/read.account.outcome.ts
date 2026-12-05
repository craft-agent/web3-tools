import { isToolError, type ToolError } from "../errors"
import { cutText } from "./text"

/** What one read of a call came to: its answer, or the error it failed with. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ToolError }

/**
 * `read` as an {@link Outcome}: a failure of the read is kept to be reported, while anything else, a cancellation
 * above all, still throws.
 */
export async function attempt<T>(read: Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await read }
  } catch (error) {
    if (isToolError(error)) return { ok: false, error }
    throw error
  }
}

/** The value of a read the result cannot do without; its failure fails the call. */
export function needed<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

/** A short reason a read failed, from the error's code and message, which name the network and carry no venue text. */
export function reasonOf(error: ToolError): string {
  return cutText(`${error.code}: ${error.message}`)
}

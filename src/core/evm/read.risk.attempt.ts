import { isAbortError, ToolError } from "../errors"

/** What a read that may fail came to: its value, or why it failed. */
export type Attempt<T> = { ok: true; value: T } | { ok: false; reason: string }

/**
 * Runs `task`; a failure of the chain or a service is `{ ok: false }` with its code and message, so the caller can
 * name it as unread. A cancellation and anything that is no `ToolError` (a bug) is thrown on.
 */
export async function attempt<T>(task: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await task() }
  } catch (error) {
    if (isAbortError(error) || !(error instanceof ToolError)) throw error
    return { ok: false, reason: `${error.code}: ${error.message}` }
  }
}

import type { JsonValue } from "../errors"

/** The most candidates an error lists. */
export const MAX_CANDIDATES = 10

/** The `details` of an error that offers `items` to choose from: at most {@link MAX_CANDIDATES}, and how many were left out. */
export function candidateDetails<T extends JsonValue>(
  items: readonly T[],
): {
  candidates: T[]
  candidates_omitted: number
} {
  return {
    candidates: items.slice(0, MAX_CANDIDATES),
    candidates_omitted: Math.max(0, items.length - MAX_CANDIDATES),
  }
}

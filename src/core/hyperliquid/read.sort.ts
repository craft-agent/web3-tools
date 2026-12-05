import { compareDecimals, type Decimal } from "./decimal"

/** Every way `markets` and `spots` order a list; `spots` offers only some of them. */
export const SORTS = ["volume", "open_interest", "funding", "change", "name"] as const

/** One way to order a list. */
export type Sort = (typeof SORTS)[number]

/** The order a list has when the call gives none. */
export const DEFAULT_SORT = "volume" satisfies Sort

/** How many entries a list has when the call gives no `limit`. */
export const DEFAULT_LIMIT = 20

/** The most entries a `limit` may ask for. */
export const MAX_LIMIT = 100

/** Orders larger values first and a value that is not there (`null`) last; the comparison is exact. */
export function largestFirst(a: Decimal | null, b: Decimal | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1
  return compareDecimals(b, a)
}

/** Orders texts by their code points, so the order does not depend on a locale. */
export function byText(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** `items` cut to `limit`, with how many that left out. */
export function capped<T>(items: readonly T[], limit: number): { shown: T[]; omitted: number } {
  return { shown: items.slice(0, limit), omitted: Math.max(0, items.length - limit) }
}

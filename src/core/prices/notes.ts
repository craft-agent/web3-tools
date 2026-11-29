import type { Price } from "./schema"

/**
 * What the prices of a holding list could not read, for a result's `not_read`: the native coin's price when it failed,
 * and a line for each reason the token prices failed with, counting the tokens it touched.
 */
export function failureNotes(prices: readonly Price[], native: Price): string[] {
  const counts = new Map<string, number>()
  for (const price of prices)
    if (price.status === "not_read") counts.set(price.reason, (counts.get(price.reason) ?? 0) + 1)
  return [
    ...(native.status === "not_read" ? [`native price: ${native.reason}`] : []),
    ...[...counts].map(([reason, count]) => `prices of ${count} tokens: ${reason}`),
  ]
}

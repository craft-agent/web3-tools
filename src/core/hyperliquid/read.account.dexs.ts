import { attempt, type Outcome } from "./read.account.outcome"
import { readPerpState } from "./read.account.perps"
import type { PerpStateAnswer } from "./venue.account"
import type { Venue } from "./venue"

/** How many builder dexs' states are asked for at once; the venue budgets requests by weight, so never all together. */
export const DEX_CONCURRENCY = 4

/** A builder dex of `perpDexs`: its place in the venue's list, which an asset id is computed from, and its name. */
export type BuilderDex = { index: number; name: string }

/** What reading one builder dex's state came to. */
export type DexRead = { dex: BuilderDex; state: Outcome<PerpStateAnswer> }

/**
 * The results of `run` over `items`, in their order, with at most `width` running at once. A failure of `run` stops
 * the pool from starting more and rejects with it.
 */
async function pool<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let stopped = false
  const worker = async (): Promise<void> => {
    while (!stopped && next < items.length) {
      const place = next++
      try {
        results[place] = await run(items[place] as T)
      } catch (error) {
        stopped = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return results
}

/**
 * The state of each of `dexs` for `user`, in the order given, {@link DEX_CONCURRENCY} at a time. A dex whose read
 * failed is an outcome naming the error, never an empty state; a cancellation throws.
 */
export function readBuilderStates(venue: Venue, user: string, dexs: readonly BuilderDex[]): Promise<DexRead[]> {
  return pool(dexs, DEX_CONCURRENCY, async (dex) => ({
    dex,
    state: await attempt(readPerpState(venue, user, dex.name)),
  }))
}

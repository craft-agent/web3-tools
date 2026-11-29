type Entry<V> = { value: V; expires: number }

const caches: TtlCache<unknown>[] = []

/** A process-wide cache whose entries live for a time, the oldest going first past `max`. */
export class TtlCache<V> {
  readonly #ttlMs: number
  readonly #max: number
  readonly #entries = new Map<string, Entry<V>>()

  constructor(ttlMs: number, max: number) {
    this.#ttlMs = ttlMs
    this.#max = max
    caches.push(this as TtlCache<unknown>)
  }

  /** The value kept under `key` that has not expired by `now` (milliseconds since the epoch). */
  get(key: string, now: number): V | undefined {
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    if (entry.expires <= now) {
      this.#entries.delete(key)
      return undefined
    }
    return entry.value
  }

  /** Keeps `value` under `key` until `now` plus the time to live. */
  set(key: string, value: V, now: number): void {
    this.#entries.delete(key)
    this.#entries.set(key, { value, expires: now + this.#ttlMs })
    if (this.#entries.size > this.#max) this.#entries.delete(this.#entries.keys().next().value as string)
  }

  clear(): void {
    this.#entries.clear()
  }
}

/** Forgets every price and coin list kept in the process; tests use it so one test's answers do not reach another's. */
export function resetPriceCache(): void {
  for (const cache of caches) cache.clear()
}

import type { LoadedIdl } from "./idl.types"

/** How long a read IDL is kept: ten minutes. */
export const IDL_TTL_MS = 10 * 60 * 1000

/** The most IDLs kept at once; the oldest goes first. */
const MAX_ENTRIES = 32

/**
 * The IDLs a process has read, by cluster and program, each kept for ten minutes. An IDL can change when its
 * program is upgraded, so a cached one may be up to ten minutes behind the cluster. Only an IDL that was read is
 * kept: a failed read, and a program with no IDL, are asked again next time.
 */
export class IdlCache {
  readonly #entries = new Map<string, { loaded: LoadedIdl; expires: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /** The IDL read for `program` on `chain` less than ten minutes ago, if any. */
  get(chain: string, program: string): LoadedIdl | undefined {
    const key = `${chain}:${program}`
    const entry = this.#entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expires <= this.now()) {
      this.#entries.delete(key)
      return undefined
    }
    return entry.loaded
  }

  /** Keeps `loaded` as the IDL of `program` on `chain`, replacing an earlier one. */
  set(chain: string, program: string, loaded: LoadedIdl): void {
    const key = `${chain}:${program}`
    this.#entries.delete(key)
    this.#entries.set(key, { loaded, expires: this.now() + IDL_TTL_MS })
    while (this.#entries.size > MAX_ENTRIES) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
    }
  }

  /** Forgets every IDL. */
  clear(): void {
    this.#entries.clear()
  }
}

/** The cache every read of the process shares. */
export const idlCache = new IdlCache()

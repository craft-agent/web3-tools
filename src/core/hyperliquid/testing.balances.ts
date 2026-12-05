import { add, formatExact, subtract, sum, type Decimal } from "./decimal"
import type { FakeToken } from "./testing.state"
import { decimalOf } from "./venue.decimal"

const NO_FIGURE = "0.0"

/** A spot balance to add: its total, and what else a test needs; the rest has a default. */
export type FakeBalanceInput = {
  total: string
  hold?: string
  entryNtl?: string
  /** The token's index; by default the index of the token the fake lists under the coin's name, none when it lists none. `null` gives no index. */
  token?: number | null
}

/** The tokens the fake venue lists, by name and index. */
export type TokenList = () => readonly Pick<FakeToken, "name" | "index">[]

/** One balance as `spotClearinghouseState` lists it. */
type BalanceRow = { coin: string; token?: number; total: string; hold: string; entryNtl: string }

/**
 * The spot balances of one account, as `spotClearinghouseState` gives them, which a move changes: what is free of a
 * token (its total less its hold), a move of it, and the venue's "available after maintenance" figures, which only an
 * account whose mode keeps one balance has (`setCap`).
 */
export class FakeSpotBalances {
  readonly #tokens: TokenList
  readonly #rows: BalanceRow[] = []
  readonly #caps = new Map<number, string>()

  constructor(tokens: TokenList) {
    this.#tokens = tokens
  }

  add(coin: string, input: FakeBalanceInput): void {
    const token = input.token === undefined ? this.#tokens().find((entry) => entry.name === coin)?.index : input.token
    this.#rows.push({
      coin,
      ...(token === undefined || token === null ? {} : { token }),
      total: input.total,
      hold: input.hold ?? NO_FIGURE,
      entryNtl: input.entryNtl ?? NO_FIGURE,
    })
  }

  /** What is free of the token with this index: the totals of its balances less their holds. */
  free(token: number): Decimal {
    return sum(
      this.#rows.filter((row) => row.token === token).map((row) => subtract(decimalOf(row.total), decimalOf(row.hold))),
    )
  }

  /** Moves `delta`, which is signed, into the token's first balance, which a token the account held none of gets under its listed name. */
  move(token: number, delta: Decimal): void {
    const row = this.#rows.find((entry) => entry.token === token)
    if (row) {
      row.total = formatExact(add(decimalOf(row.total), delta))
      return
    }
    const name = this.#tokens().find((entry) => entry.index === token)?.name ?? `token ${token}`
    this.#rows.push({ coin: name, token, total: formatExact(delta), hold: NO_FIGURE, entryNtl: NO_FIGURE })
  }

  /** Sets the figure the venue gives as what is available of the token after maintenance. */
  setCap(token: number, figure: string): void {
    this.#caps.set(token, figure)
  }

  /** The answer to `spotClearinghouseState`. */
  answer(): unknown {
    return {
      balances: this.#rows,
      ...(this.#caps.size === 0 ? {} : { tokenToAvailableAfterMaintenance: [...this.#caps] }),
    }
  }
}

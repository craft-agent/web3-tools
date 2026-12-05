import { isEvmAddress, parseEvmAddress } from "../evm/address"
import type { Venue } from "./venue"

/** What the message of an answer that does not fit calls each of the lists and books a read uses. */
export const ANSWER = {
  dexs: "list of dexs",
  markets: "list of perp markets",
  tokens: "list of spot tokens",
  pairs: "list of spot pairs",
  book: "order book",
  candles: "list of candles",
  funding: "list of funding rows",
  role: "account role",
  mode: "account mode",
  fees: "list of fee rates",
  balances: "list of spot balances",
  state: "perp account state",
  openOrders: "list of open orders",
  history: "list of historical orders",
  orderStatus: "order status",
  leverage: "account leverage",
  fills: "list of fills",
  payments: "list of funding payments",
  ledger: "list of ledger updates",
  portfolio: "account portfolio",
} as const

/** The separator between a builder dex's name and a coin in the name of its markets (`xyz:GOLD`). */
export const DEX_PREFIX_SEPARATOR = ":"

/** An address the venue gave, in EIP-55 form; the venue writes them in lower case, which is taken as it is. */
export function checksummed(address: string | null | undefined): string | null {
  return address === null || address === undefined ? null : parseEvmAddress(address.toLowerCase())
}

/** `text` as an address in EIP-55 form when the venue wrote an address (any case), else `null`. */
export function asAddress(text: string): string | null {
  return isEvmAddress(text) ? parseEvmAddress(text.toLowerCase()) : null
}

/**
 * Whether every market name of a dex's universe fits its place: a builder dex's start with its name (`dexName`), the
 * own dex's (`null`) carry no prefix.
 */
export function marketNamesFit(dexName: string | null, universe: readonly { readonly name: string }[]): boolean {
  const prefix = dexName === null ? null : `${dexName}${DEX_PREFIX_SEPARATOR}`
  return universe.every((market) =>
    prefix === null ? !market.name.includes(DEX_PREFIX_SEPARATOR) : market.name.startsWith(prefix),
  )
}

/**
 * The `items` by the key the venue gives, which is not their place in the list. A key given twice is no listing to
 * trust: it fails as the venue answering an unexpected `what`.
 */
export function indexed<K, T>(venue: Venue, items: readonly T[], keyOf: (item: T) => K, what: string): Map<K, T> {
  const byKey = new Map<K, T>()
  for (const item of items) {
    const key = keyOf(item)
    if (byKey.has(key)) throw venue.unexpected(what)
    byKey.set(key, item)
  }
  return byKey
}

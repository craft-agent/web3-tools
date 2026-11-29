import { isPlainObject } from "../rpc/mask"

/** The most characters of text from a stranger (a name, a symbol, a URI, a memo, an extension's value) a result carries. */
const MAX_TEXT_CHARS = 200

/** The most entries of a list inside an extension's state a result carries. */
const MAX_LIST_ITEMS = 20

/** Where text was cut: the field's path and its length in characters (code points) before the cut. */
export type Cut = { path: string; truncated_from: number }

/** `text` cut to {@link MAX_TEXT_CHARS} characters at a whole character; a cut is added to `cuts` under `path`. */
export function cutChars(text: string, path: string, cuts: Cut[]): string {
  const characters = Array.from(text)
  if (characters.length <= MAX_TEXT_CHARS) return text
  cuts.push({ path, truncated_from: characters.length })
  return characters.slice(0, MAX_TEXT_CHARS).join("")
}

/**
 * `value`, a JSON value a node parsed, with every string cut to {@link MAX_TEXT_CHARS} characters and every list to
 * {@link MAX_LIST_ITEMS} entries, each cut added to `cuts` under its path (`state.uri`, `state.items`).
 */
export function boundedValue(value: unknown, path: string, cuts: Cut[]): unknown {
  if (typeof value === "string") return cutChars(value, path, cuts)
  if (Array.isArray(value)) {
    if (value.length > MAX_LIST_ITEMS) cuts.push({ path, truncated_from: value.length })
    return value.slice(0, MAX_LIST_ITEMS).map((item, index) => boundedValue(item, `${path}[${index}]`, cuts))
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, boundedValue(entry, `${path}.${name}`, cuts)]),
    )
  }
  return value
}

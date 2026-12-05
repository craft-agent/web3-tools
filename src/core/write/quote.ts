/** The most of a service's sentence an error or a row's note quotes. */
export const MAX_QUOTED_LENGTH = 200

/** A run of hex digits too long for a hash or an address: it could be the transaction itself, which no error carries. */
const LONG_HEX = /(?:0x)?[0-9a-fA-F]{66,}/g

/** A sentence from outside as an error may quote it: a long run of hex digits replaced by `…`, then cut to 200 characters. */
export function quotedText(text: string): string {
  return text.replace(LONG_HEX, "…").slice(0, MAX_QUOTED_LENGTH)
}

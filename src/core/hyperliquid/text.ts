/** The most characters of text chosen by a stranger (a dex's or a token's name) a result carries; the rest is cut. */
export const MAX_TEXT_CHARS = 200

/** The most characters of a caller's own input a message echoes back; the rest is cut. */
export const MAX_ECHO_CHARS = 40

/** `text` cut to {@link MAX_TEXT_CHARS} characters, at a whole character. */
export function cutText(text: string): string {
  const characters = Array.from(text)
  return characters.length <= MAX_TEXT_CHARS ? text : characters.slice(0, MAX_TEXT_CHARS).join("")
}

/** A caller's own `text` as a message may echo it: cut to {@link MAX_ECHO_CHARS} characters, with `…` where cut. */
export function echoText(text: string): string {
  const characters = Array.from(text)
  return characters.length <= MAX_ECHO_CHARS ? text : `${characters.slice(0, MAX_ECHO_CHARS).join("")}…`
}

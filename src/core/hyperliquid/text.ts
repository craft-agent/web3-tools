/** The most characters of text chosen by a stranger (a dex's or a token's name) a result carries; the rest is cut. */
export const MAX_TEXT_CHARS = 200

/** `text` cut to {@link MAX_TEXT_CHARS} characters, at a whole character. */
export function cutText(text: string): string {
  const characters = Array.from(text)
  return characters.length <= MAX_TEXT_CHARS ? text : characters.slice(0, MAX_TEXT_CHARS).join("")
}

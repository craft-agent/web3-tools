/** The kinds of power a function's name can suggest. */
export const POWER_CLASSES = [
  "mint",
  "burn",
  "pause",
  "blocklist",
  "fees",
  "limits",
  "trading",
  "upgrade",
  "control",
  "funds",
] as const

/** One kind of power a function's name suggests. */
export type PowerClass = (typeof POWER_CLASSES)[number]

/** What a list of powers was found from: a verified ABI, or names the signature database gave for selectors. */
export type PowerBasis = "verified_abi" | "guessed_selectors"

/** A function whose name is read for powers: its name, and the canonical signature that is shown. */
export type NamedFunction = { name: string; signature: string }

/** One kind of power and the functions whose names suggest it. */
export type Power = {
  class: PowerClass
  /** At most 8 canonical signatures, in the order they were given. */
  functions: string[]
  /** Functions that matched beyond the 8 listed. */
  functions_omitted: number
  basis: PowerBasis
}

/** The most functions one power lists. */
const MAX_FUNCTIONS = 8

/** The most consecutive words of a name that are read together as one (`add`, `Black`, `List`). */
const MAX_RUN = 3

/**
 * How a class finds itself in a name's words: a word that starts with one of `prefixes` (`mint` is also `minter`),
 * or consecutive words that together are one of `phrases` (`Black`, `List` are `blacklist`).
 */
type Rule = { prefixes: readonly string[]; phrases: readonly string[] }

const RULES: Readonly<Record<PowerClass, Rule>> = {
  mint: { prefixes: ["mint"], phrases: [] },
  burn: { prefixes: ["burn"], phrases: [] },
  pause: { prefixes: ["pause", "unpause"], phrases: [] },
  blocklist: {
    prefixes: ["freez", "froz", "unfreez", "unfroz"],
    phrases: [
      "blacklist",
      "blocklist",
      "denylist",
      "unblacklist",
      "unblocklist",
      "blacklisted",
      "blocklisted",
      "deny",
      "undeny",
      "denied",
      "ban",
      "unban",
      "bans",
      "banned",
      "unbanned",
    ],
  },
  fees: { prefixes: [], phrases: ["fee", "fees", "tax", "taxes"] },
  limits: {
    prefixes: [],
    phrases: [
      "limit",
      "limits",
      "limited",
      "cooldown",
      "maxtx",
      "maxtxn",
      "maxtransaction",
      "maxwallet",
      "maxbuy",
      "maxsell",
      "maxhold",
      "maxholding",
    ],
  },
  trading: {
    prefixes: [],
    phrases: ["trading", "enabletrading", "opentrading", "settrading", "starttrading"],
  },
  upgrade: { prefixes: [], phrases: ["upgrade", "setimplementation"] },
  control: {
    prefixes: [],
    phrases: [
      "transferownership",
      "renounceownership",
      "acceptownership",
      "transferowner",
      "setowner",
      "grantrole",
      "revokerole",
      "renouncerole",
      "setadmin",
      "changeadmin",
    ],
  },
  funds: { prefixes: ["withdraw", "rescue", "sweep", "recover", "skim", "emergency"], phrases: [] },
}

/** The words of a name in lower case: split at `_` and `$`, at digits, at a capital after a lower-case letter, and after an acronym. */
export function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase())
}

function matches(rule: Rule, words: readonly string[]): boolean {
  if (words.some((word) => rule.prefixes.some((prefix) => word.startsWith(prefix)))) return true
  return words.some((_, start) =>
    Array.from({ length: MAX_RUN }, (__, length) => words.slice(start, start + length + 1).join("")).some((run) =>
      rule.phrases.includes(run),
    ),
  )
}

/**
 * The classes of power a function's `name` suggests, every one it matches and not the first: `mintFee` is `mint` and
 * `fees`, `withdrawFees` is `funds` and `fees`. A name is read as words (`addBlackList` is `add`, `black`, `list`), so
 * `setBanner` and `bankroll` match nothing. A name is a lead, not proof of what the code does: a function can be named
 * for a power it lacks, and hold one under another name.
 */
export function powersOfName(name: string): PowerClass[] {
  const words = wordsOf(name)
  return POWER_CLASSES.filter((powerClass) => matches(RULES[powerClass], words))
}

/**
 * The powers `functions` suggest by name, one entry per class that any of them matches, in the order of
 * `POWER_CLASSES`; each lists at most 8 functions and counts the rest. A function listed twice counts once. `basis`
 * says where the names come from, and with it how far to trust them: a verified ABI's names are the contract's own,
 * a guessed one is a signature database's candidate for a selector found in the code.
 */
export function classifyPowers(functions: readonly NamedFunction[], basis: PowerBasis): Power[] {
  const byClass = new Map<PowerClass, string[]>()
  const seen = new Set<string>()
  for (const { name, signature } of functions) {
    if (seen.has(signature)) continue
    seen.add(signature)
    for (const powerClass of powersOfName(name))
      byClass.set(powerClass, [...(byClass.get(powerClass) ?? []), signature])
  }
  return POWER_CLASSES.flatMap((powerClass) => {
    const matched = byClass.get(powerClass)
    if (matched === undefined) return []
    return [
      {
        class: powerClass,
        functions: matched.slice(0, MAX_FUNCTIONS),
        functions_omitted: Math.max(matched.length - MAX_FUNCTIONS, 0),
        basis,
      },
    ]
  })
}

import { powersOfName, wordsOf, type PowerClass } from "./contract.powers"
import type { StateRank, StateReading } from "./read.contract.state"
import { ZERO_ADDRESS, type Holder } from "./read.risk.controllers"

/** One value a contract's argument-free view function answered. */
export type StateEntry = StateReading["state"][number]

/** The words of a getter's name that make it a role: the one who holds a power over the contract. */
const ROLE_WORDS: ReadonlySet<string> = new Set([
  "owner",
  "admin",
  "minter",
  "pauser",
  "blacklister",
  "rescuer",
  "governor",
  "governance",
  "guardian",
  "operator",
  "manager",
  "controller",
  "authority",
])

/** The getters a risk read wants before the rest, in this order, after the roles. */
const FACT_GETTERS = ["paused", "name", "symbol", "decimals", "totalSupply", "cap", "maxSupply"]

/** The power classes whose current values are read from state getters. */
const VALUE_CLASSES: readonly PowerClass[] = ["fees", "limits"]

/** The getters whose answer, the zero address, says ownership was renounced. */
const OWNER_GETTERS = ["owner", "getOwner"]

/** The name of a getter from its canonical signature (`owner()`). */
export function getterName(signature: string): string {
  return signature.slice(0, signature.indexOf("("))
}

/** Whether a getter's name has a role word (case-insensitively, as a whole word): `owner`, `getOwner`, `masterMinter`. */
export function isRoleName(name: string): boolean {
  return wordsOf(name).some((word) => ROLE_WORDS.has(word))
}

/**
 * The order a risk read calls state getters in, so the 25 it reads cover what it needs: the roles first, then the
 * paused flag and the token facts, then getters named like fees or limits, then the rest.
 */
export const riskRank: StateRank = (name) => {
  if (isRoleName(name)) return 0
  const fact = FACT_GETTERS.indexOf(name)
  if (fact >= 0) return 1 + fact
  return VALUE_CLASSES.some((powerClass) => powersOfName(name).includes(powerClass))
    ? 1 + FACT_GETTERS.length
    : 2 + FACT_GETTERS.length
}

/** The answer of the getter `name` (without arguments), when it was read. */
export function entryOf(state: readonly StateEntry[], name: string): StateEntry | undefined {
  return state.find((entry) => entry.function === `${name}()`)
}

/** The address a getter answered, in checksum case; `undefined` for any other value. */
function addressOf(entry: StateEntry): string | undefined {
  return entry.type === "address" && typeof entry.value === "string" ? entry.value : undefined
}

/** The addresses the role getters answered, in the order they were read. */
export function roleHolders(state: readonly StateEntry[]): Holder[] {
  return state.flatMap((entry) => {
    const address = addressOf(entry)
    const role = getterName(entry.function)
    return address !== undefined && isRoleName(role) ? [{ role, address }] : []
  })
}

/** The owner getters (`owner`, `getOwner`) whose answer is the zero address: where ownership was renounced. */
export function renouncedOwners(state: readonly StateEntry[]): string[] {
  return OWNER_GETTERS.filter((name) => {
    const entry = entryOf(state, name)
    return entry !== undefined && addressOf(entry) === ZERO_ADDRESS
  })
}

/** What the getters named like `powerClass` (`buyFee` for fees, `maxTxAmount` for limits) answered, by signature. */
export function valuesOfClass(state: readonly StateEntry[], powerClass: PowerClass): Record<string, unknown> {
  if (!VALUE_CLASSES.includes(powerClass)) return {}
  return Object.fromEntries(
    state
      .filter((entry) => powersOfName(getterName(entry.function)).includes(powerClass))
      .map((entry) => [entry.function, entry.value]),
  )
}

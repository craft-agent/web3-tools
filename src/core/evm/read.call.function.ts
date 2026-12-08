import { ToolError } from "../errors"
import { canonicalSignature, parseSignature } from "./abi.signature"
import { firstUnasked, unaskedWords } from "./abi.sources.words"
import type { AbiItem } from "./abi.types"
import type { ResolvedAbi } from "./proxy"

/** The most candidate signatures a refusal lists. */
const MAX_CANDIDATES = 10

function refuse(message: string, candidates: readonly AbiItem[]): ToolError {
  const signatures = candidates.slice(0, MAX_CANDIDATES).map(canonicalSignature)
  const listed = signatures.length === 0 ? "" : ` Candidates: ${signatures.join(", ")}.`
  return new ToolError("invalid_argument", `${message}${listed} Pass \`function\` as a signature to call one.`, {
    details: { candidates: signatures },
  })
}

/** The function a signature given as text names (`transfer(address,uint256)`, or with `returns` and a mutability). */
export function functionFromSignature(text: string): AbiItem {
  const item = parseSignature(text)
  if (item.type !== "function") {
    throw new ToolError(
      "invalid_argument",
      `\`function\` must be a function signature, not ${item.type === "event" ? "an event" : "an error"}.`,
    )
  }
  return item
}

/** Why a bare name cannot be looked up: no ABI is verified (and which source was not asked), or the sources could not be read. */
function noAbiReason({ contract, implementation }: ResolvedAbi): string {
  const failures = [contract, implementation].flatMap((lookup) =>
    lookup?.status === "not_read" ? lookup.failures : [],
  )
  if (failures.length === 0) {
    const unasked = firstUnasked([contract, implementation])
    return `the contract has no verified ABI${unasked === undefined ? "" : unaskedWords(unasked)}`
  }
  return `the verified sources could not be read (${failures.map(({ source, reason }) => `${source}: ${reason}`).join("; ")})`
}

/**
 * The function `name` names in the verified ABI (the implementation's merged in), chosen by the number of
 * arguments `count` when it is overloaded. An unknown name, an overload that takes no `count` arguments, and a name
 * that two overloads of that count share are `invalid_argument` listing up to 10 candidate signatures, as is a
 * contract with no verified ABI (or whose sources could not be read), where a bare name cannot be resolved.
 */
export function functionFromAbi(name: string, count: number, resolved: ResolvedAbi): AbiItem {
  const verified = resolved.contract.status === "verified" || resolved.implementation?.status === "verified"
  if (!verified) throw refuse(`Cannot look up "${name}": ${noAbiReason(resolved)}.`, [])
  const functions = resolved.abi.map(({ item }) => item).filter((item) => item.type === "function")
  const named = functions.filter((item) => item.name === name)
  if (named.length === 0) {
    const lower = name.toLowerCase()
    const similar = functions.filter(
      (item) => item.name.toLowerCase().includes(lower) || lower.includes(item.name.toLowerCase()),
    )
    throw refuse(`The verified ABI has no function named "${name}".`, similar.length > 0 ? similar : functions)
  }
  const fitting = named.filter((item) => item.inputs.length === count)
  const [only] = fitting
  if (fitting.length === 1 && only) return only
  if (fitting.length === 0) {
    throw refuse(`No function named "${name}" takes ${count} argument${count === 1 ? "" : "s"}.`, named)
  }
  throw refuse(
    `"${name}" names ${fitting.length} overloads that take ${count} argument${count === 1 ? "" : "s"}.`,
    fitting,
  )
}

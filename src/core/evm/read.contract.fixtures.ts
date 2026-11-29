import { abiString, word } from "./abi"
import type { FakeEvmChain } from "./testing"
import { selectorOf } from "./testing.contracts"

/** One parameter of a JSON ABI as a service gives it: a type and no name. */
const param = (type: string) => ({ type, name: "" })

/** A function of a JSON ABI as a service gives it. */
export function abiFunction(name: string, inputs: string[], outputs: string[], stateMutability: string) {
  return { type: "function", name, inputs: inputs.map(param), outputs: outputs.map(param), stateMutability }
}

/** An event of a JSON ABI: its fields are `type` or `indexed type`. */
export function abiEvent(name: string, fields: string[]) {
  return {
    type: "event",
    name,
    anonymous: false,
    inputs: fields.map((field) => {
      const [type = "", indexed] = field.split(" ").reverse()
      return { ...param(type), indexed: indexed === "indexed" }
    }),
  }
}

/** A custom error of a JSON ABI. */
export function abiError(name: string, inputs: string[]) {
  return { type: "error", name, inputs: inputs.map(param) }
}

/** The ABI of a vault: plain state, a constant, a view that reverts, and write functions with telling names. */
export const VAULT_ABI = [
  abiFunction("owner", [], ["address"], "view"),
  abiFunction("paused", [], ["bool"], "view"),
  abiFunction("name", [], ["string"], "view"),
  abiFunction("symbol", [], ["string"], "view"),
  abiFunction("decimals", [], ["uint8"], "view"),
  abiFunction("totalSupply", [], ["uint256"], "view"),
  abiFunction("DOMAIN_SEPARATOR", [], ["bytes32"], "view"),
  abiFunction("broken", [], ["uint256"], "view"),
  abiFunction("garbled", [], ["address"], "view"),
  abiFunction("config", [], ["uint256", "uint256"], "view"),
  abiFunction("balanceOf", ["address"], ["uint256"], "view"),
  abiFunction("mintFee", ["uint256"], [], "nonpayable"),
  abiFunction("setBanner", ["string"], [], "nonpayable"),
  abiFunction("withdrawFees", [], [], "nonpayable"),
  abiFunction("transferOwnership", ["address"], [], "nonpayable"),
  abiFunction("deposit", [], [], "payable"),
  abiEvent("Deposited", ["indexed address", "uint256"]),
  abiError("Unauthorized", ["address"]),
]

/** What the vault answers, by signature: the return data of each state function that does answer. */
export function vaultAnswers(owner: string): Record<string, string> {
  return {
    "owner()": `0x${word(BigInt(owner))}`,
    "paused()": `0x${word(0n)}`,
    "name()": abiString("Vault"),
    "symbol()": abiString("VLT"),
    "decimals()": `0x${word(18n)}`,
    "totalSupply()": `0x${word(1_000n)}`,
    "DOMAIN_SEPARATOR()": `0x${word(7n)}`,
    "garbled()": "0x1234",
  }
}

/** Puts a contract at `address` that answers `answers` (return data by signature) and reverts for any other call. */
export function addStatic(
  fake: FakeEvmChain,
  address: string,
  answers: Record<string, string>,
  reverts: Record<string, string> = {},
): void {
  const bySelector = (entries: Record<string, string>) =>
    new Map(Object.entries(entries).map(([signature, data]) => [selectorOf(signature), data]))
  fake.addContract(address, { kind: "static", answers: bySelector(answers), reverts: bySelector(reverts) })
}

/** The code of a contract whose dispatcher compares calldata against `selectors` (8 hex digits each), as `0x` hex. */
export function dispatcherCode(...selectors: string[]): string {
  return `0x6080604052${selectors.map((selector) => `8063${selector}1461001f57`).join("")}00`
}

import { bytesToHex } from "@noble/curves/utils.js"
import { ENS_UNIVERSAL_RESOLVER_ADDRESS, FEE_ORACLES } from "../chains/evm"
import { bytesOfHex, bytesTail, readWord, word, WORD_BYTES } from "./abi"
import { oracleOutcome, type FakeOracle } from "./testing.answers"
import {
  addressKey,
  revertData,
  runContractCall,
  selectorOf,
  type CallOutcome,
  type FakeContract,
} from "./testing.contracts"
import { ensOutcome, type FakeEnsEntry } from "./testing.ens"

/** What a call to the fake chain runs against. */
export type CallEnv = {
  readonly contracts: ReadonlyMap<string, FakeContract>
  readonly ens: ReadonlyMap<string, FakeEnsEntry>
  readonly oracle: FakeOracle
  /** Where the fake holds Multicall3; `undefined` when it does not, so a call to it answers nothing. */
  readonly multicall: string | undefined
  balanceOf(address: string): bigint
}

const SELECTORS = {
  getL1Fee: selectorOf("getL1Fee(bytes)"),
  getOperatorFee: selectorOf("getOperatorFee(uint256)"),
  tokenRatio: selectorOf("tokenRatio()"),
  aggregate3: selectorOf("aggregate3((address,bool,bytes)[])"),
  getEthBalance: selectorOf("getEthBalance(address)"),
}

const SELECTOR_DIGITS = 8
const ADDRESS_DIGITS = 40
const MULTICALL_REVERT = "Multicall3: call failed"

function oracleCall(oracle: FakeOracle, to: string, data: string): CallOutcome | undefined {
  const key = addressKey(to)
  const isOp = key === addressKey(FEE_ORACLES.op)
  if (!isOp && key !== addressKey(FEE_ORACLES.scroll)) return undefined
  const selector = data.slice(2, 2 + SELECTOR_DIGITS).toLowerCase()
  if (selector === SELECTORS.getL1Fee) return oracleOutcome(oracle.l1Fee)
  if (isOp && selector === SELECTORS.getOperatorFee) return oracleOutcome(oracle.operatorFee)
  if (isOp && selector === SELECTORS.tokenRatio) return oracleOutcome(oracle.tokenRatio)
  return { revert: "" }
}

/** Multicall3's `aggregate3`: each call of the batch runs as `run` says, and one that may not fail reverts the whole. */
function aggregate3(calldata: string, run: (to: string, data: string) => CallOutcome): CallOutcome {
  const bytes = bytesOfHex(`0x${calldata.slice(2 + SELECTOR_DIGITS)}`) as Uint8Array
  const at = (offset: number) => readWord(bytes, offset / WORD_BYTES)
  const array = Number(at(0))
  const count = Number(at(array))
  const results: { success: boolean; data: string }[] = []
  for (let index = 0; index < count; index++) {
    const tuple = array + WORD_BYTES + Number(at(array + WORD_BYTES * (1 + index)))
    const target = `0x${at(tuple).toString(16).padStart(ADDRESS_DIGITS, "0")}`
    const dataAt = tuple + Number(at(tuple + 2 * WORD_BYTES))
    const length = Number(at(dataAt))
    const data = bytesToHex(bytes.subarray(dataAt + WORD_BYTES, dataAt + WORD_BYTES + length))
    const outcome = run(target, `0x${data}`)
    if ("revert" in outcome && at(tuple + WORD_BYTES) === 0n) return { revert: MULTICALL_REVERT }
    results.push(
      "revert" in outcome
        ? { success: false, data: outcome.data ?? revertData(outcome.revert) }
        : { success: true, data: outcome.returns },
    )
  }
  const tuples = results.map(({ success, data }) => `${word(success ? 1n : 0n)}${word(64n)}${bytesTail(data)}`)
  let offset = count * WORD_BYTES
  const offsets = tuples.map((tuple) => {
    const head = word(BigInt(offset))
    offset += tuple.length / 2
    return head
  })
  return { returns: `0x${word(32n)}${word(BigInt(count))}${offsets.join("")}${tuples.join("")}` }
}

function multicallCall(env: CallEnv, to: string, data: string): CallOutcome | undefined {
  if (env.multicall === undefined || addressKey(to) !== addressKey(env.multicall)) return undefined
  const selector = data.slice(2, 2 + SELECTOR_DIGITS).toLowerCase()
  if (selector === SELECTORS.aggregate3) return aggregate3(data, (target, call) => callOutcome(env, to, target, call))
  if (selector === SELECTORS.getEthBalance) {
    const owner = `0x${data.slice(-ADDRESS_DIGITS)}`
    return { returns: `0x${word(env.balanceOf(owner))}` }
  }
  return { revert: "" }
}

/**
 * What the fake answers a call of `data` from `from` to `to`: its oracles, Multicall3 (each call of a batch
 * through this same function), the ENS Universal Resolver, a registered contract, else nothing.
 */
export function callOutcome(env: CallEnv, from: string, to: string, data: string): CallOutcome {
  const contract = env.contracts.get(addressKey(to))
  const isEns = addressKey(to) === addressKey(ENS_UNIVERSAL_RESOLVER_ADDRESS)
  return (
    oracleCall(env.oracle, to, data) ??
    multicallCall(env, to, data) ??
    (isEns ? ensOutcome(env.ens, data) : undefined) ??
    (contract ? runContractCall(contract, from, data) : { returns: "0x" })
  )
}

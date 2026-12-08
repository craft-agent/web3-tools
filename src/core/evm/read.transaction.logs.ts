import type { JsonValue } from "../errors"
import { knownEvents } from "./abi.known"
import { decodeLog } from "./abi.codec"
import { isNativeTransferLog } from "./native.log"
import type { ReceiptLog } from "./read.transaction.node"

/** A log that moves tokens, as the known standards' events say. Amounts and ids are whole numbers. */
export type TransferEvent =
  | { kind: "erc20"; token: string; from: string; to: string; amount: bigint }
  | { kind: "erc721"; token: string; from: string; to: string; tokenId: bigint }
  | { kind: "erc1155"; token: string; operator: string; from: string; to: string; tokenId: bigint; amount: bigint }
  | { kind: "deposit" | "withdrawal"; token: string; holder: string; amount: bigint }

type Values = Record<string, JsonValue | undefined>

const ERC20_TOPICS = 3
const ERC721_TOPICS = 4

/** The log's fields by name, as the first known event it decodes as gives them; `undefined` for a log no known event decodes. */
function knownLog(log: ReceiptLog): { name: string; values: Values } | undefined {
  for (const item of knownEvents(log.topics[0] ?? "")) {
    const decoded = decodeLog(item, log.topics, log.data)
    if (decoded) {
      return {
        name: item.name,
        values: Object.fromEntries(item.inputs.map((param, index) => [param.name, decoded[index]?.value])),
      }
    }
  }
  return undefined
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : ""
}

function wholeNumber(value: JsonValue | undefined): bigint | undefined {
  return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : undefined
}

function wholeNumbers(value: JsonValue | undefined): bigint[] | undefined {
  if (!Array.isArray(value)) return undefined
  const numbers = value.map(wholeNumber)
  return numbers.every((number) => number !== undefined) ? (numbers as bigint[]) : undefined
}

function batchOf(token: string, values: Values): TransferEvent[] {
  const ids = wholeNumbers(values.ids)
  const amounts = wholeNumbers(values.values)
  if (!ids || !amounts || ids.length !== amounts.length) return []
  return ids.map((tokenId, index) => ({
    kind: "erc1155",
    token,
    operator: text(values.operator),
    from: text(values.from),
    to: text(values.to),
    tokenId,
    amount: amounts[index] as bigint,
  }))
}

/**
 * The transfers, deposits and withdrawals the logs say, as the known standards' events decode them, in log order.
 * A chain's own log of a native transfer says none: it is not a token's.
 */
export function transferEvents(logs: readonly ReceiptLog[]): TransferEvent[] {
  return logs.flatMap((log): TransferEvent[] => {
    if (isNativeTransferLog(log)) return []
    const known = knownLog(log)
    if (!known) return []
    const { name, values } = known
    const token = log.address
    const from = text(values.from)
    const to = text(values.to)
    if (name === "Transfer" && log.topics.length === ERC20_TOPICS) {
      const amount = wholeNumber(values.value)
      return amount === undefined ? [] : [{ kind: "erc20", token, from, to, amount }]
    }
    if (name === "Transfer" && log.topics.length === ERC721_TOPICS) {
      const tokenId = wholeNumber(values.tokenId)
      return tokenId === undefined ? [] : [{ kind: "erc721", token, from, to, tokenId }]
    }
    if (name === "TransferSingle") {
      const tokenId = wholeNumber(values.id)
      const amount = wholeNumber(values.value)
      if (tokenId === undefined || amount === undefined) return []
      return [{ kind: "erc1155", token, operator: text(values.operator), from, to, tokenId, amount }]
    }
    if (name === "TransferBatch") return batchOf(token, values)
    const wad = wholeNumber(values.wad)
    if (wad === undefined) return []
    if (name === "Deposit") return [{ kind: "deposit", token, holder: text(values.dst), amount: wad }]
    if (name === "Withdrawal") return [{ kind: "withdrawal", token, holder: text(values.src), amount: wad }]
    return []
  })
}

import type { z } from "zod"
import { bytesOfHex } from "./abi"
import { cutHex } from "./abi.json"
import { decodeEventLog } from "./abi.decode"
import type { SourceDeps } from "./abi.sources.types"
import { isNativeLogEmitter, isNativeTransferLog } from "./native.log"
import type { AbiReader } from "./read.transaction.abi"
import { MAX_ABI_LOOKUPS, MAX_EVENTS } from "./read.transaction.limits"
import type { ReceiptLog } from "./read.transaction.node"
import type { transactionSchema } from "./read.transaction.schema"
import { resolvedAbiSummary } from "./read.decode"

type Schema = z.output<typeof transactionSchema>

/** The receipt's logs, decoded, and what was and was not looked up to decode them. */
export type EventReading = {
  events: NonNullable<Schema["events"]>
  eventsOmitted: number
  emitters: NonNullable<Schema["emitters"]>
  abiLookupsOmitted: number
  /** Whether an emitter's ABI could not be read, or was not looked up, so its logs were decoded without it. */
  abiUnread: boolean
}

/** How many logs are decoded at once; a log no ABI knows asks the signature database. */
const DECODE_BATCH = 8

/**
 * The first 100 logs of a receipt, each decoded as `decodeEventLog` does: through the verified ABI of its emitter (at
 * most 6 distinct emitters are looked up, in the order they first emit; the logs of the others are decoded from the
 * known standards and the signature database alone and counted), then the known standards, then the database's guesses.
 * A chain's own log of a native transfer, from the system address, is never looked up (it is no contract, so it is not
 * an emitter) and carries `native_transfer`; it decodes as the known `Transfer`.
 * A log with no topics is anonymous and decodes as unknown; an event nothing decodes carries its data, cut at 1024 bytes.
 */
export async function readEvents(
  logs: readonly ReceiptLog[],
  abiAt: AbiReader,
  deps: SourceDeps,
): Promise<EventReading> {
  const listed = logs.slice(0, MAX_EVENTS)
  const emitters = [...new Set(listed.map((log) => log.address).filter((address) => !isNativeLogEmitter(address)))]
  const looked = emitters.slice(0, MAX_ABI_LOOKUPS)
  const abis = new Map(await Promise.all(looked.map(async (address) => [address, await abiAt(address)] as const)))
  const events: EventReading["events"] = []
  for (let from = 0; from < listed.length; from += DECODE_BATCH) {
    const batch = await Promise.all(
      listed.slice(from, from + DECODE_BATCH).map(async (log) => {
        const { topics, data, index, address } = log
        const abi = abis.get(address)?.abi
        const { decoding, signatures } =
          topics.length === 0
            ? { decoding: { source: "unknown" as const }, signatures: "not_needed" as const }
            : await decodeEventLog(topics, data, { abi, deps })
        const bytes = bytesOfHex(data) as Uint8Array
        return {
          index,
          address,
          topics,
          decoding,
          signatures,
          ...(isNativeTransferLog(log) ? { native_transfer: true as const } : {}),
          ...(decoding.source === "unknown" && bytes.length > 0 ? { data: cutHex(bytes).hex } : {}),
        }
      }),
    )
    events.push(...batch)
  }
  return {
    events,
    eventsOmitted: logs.length - listed.length,
    emitters: looked.flatMap((address) => {
      const resolved = abis.get(address)
      if (!resolved) return []
      return [
        {
          address,
          abi: resolvedAbiSummary(resolved),
        },
      ]
    }),
    abiLookupsOmitted: emitters.length - looked.length,
    abiUnread: emitters.length > looked.length || looked.some((address) => !abis.get(address)),
  }
}

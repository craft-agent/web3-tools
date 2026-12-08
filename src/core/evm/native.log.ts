import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { ERC20_TOPICS, EVENT_TOPICS } from "./read.topics"

const EMITTER = NATIVE_TRANSFER_LOG_ADDRESS.toLowerCase()

/** Whether `address` is the one a chain emits its own logs from: no token and no contract, in any letter case. */
export function isNativeLogEmitter(address: string): boolean {
  return address.toLowerCase() === EMITTER
}

/**
 * Whether `log` is a chain's own log of a native transfer: from the system address, with ERC-20 `Transfer`'s topic and
 * topic count.
 */
export function isNativeTransferLog(log: { address: string; topics: readonly string[] }): boolean {
  return (
    isNativeLogEmitter(log.address) && log.topics.length === ERC20_TOPICS && log.topics[0] === EVENT_TOPICS.transfer
  )
}

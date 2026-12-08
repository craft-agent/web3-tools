import { ToolError } from "../errors"
import { MAX_TRANSACTION_BYTES } from "./message"
import { decodeMessage, decodeTransaction, type DecodedTransaction } from "./message.decode"
import { decodeVersionOne, VERSION_ONE_BYTE } from "./message.decode.v1"

function refuse(message: string): ToolError {
  return new ToolError("invalid_argument", message)
}

/**
 * What `bytes` are: a version 1 transaction or message (its first byte says so), or else a serialized legacy or v0
 * transaction, or else a bare message (no signatures, `signed` empty). Over 1232 bytes is not a legacy or v0
 * transaction, and anything that is neither is `invalid_argument` naming why each reading failed.
 */
export function decodeSerialized(bytes: Uint8Array): DecodedTransaction {
  if (bytes.length === 0) throw refuse("The input is empty: it is not a transaction.")
  if (bytes[0] === VERSION_ONE_BYTE) return decodeVersionOne(bytes)
  if (bytes.length > MAX_TRANSACTION_BYTES) {
    throw refuse(
      `The input is ${bytes.length} bytes; a legacy or v0 transaction is at most ${MAX_TRANSACTION_BYTES}: it is not one.`,
    )
  }
  try {
    return decodeTransaction(bytes)
  } catch (asTransaction) {
    if (!(asTransaction instanceof ToolError)) throw asTransaction
    try {
      return { signed: [], message: decodeMessage(bytes) }
    } catch (asMessage) {
      if (!(asMessage instanceof ToolError)) throw asMessage
      throw refuse(
        `The input is not a transaction (${asTransaction.message}) and not a message (${asMessage.message}).`,
      )
    }
  }
}

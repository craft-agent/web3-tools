import { z } from "zod"
import { failureReason, isFailedRead } from "./read.failure"
import { COMMITMENT, readAnswer, wholeNumber } from "./reads"
import type { JsonRpcClient } from "../rpc/client"

/** The cluster's current epoch, or why it could not be read. */
export type EpochRead = { epoch: bigint } | { failure: string }

const epochInfoSchema = z.object({ epoch: wholeNumber })

/**
 * The cluster's current epoch (`getEpochInfo` at `confirmed`), which a transfer fee's two settings are told apart by.
 * The answer has no context: it names no slot, so it is not recorded in the read's slots and is not pinned to the read's
 * slot, and the epoch is the cluster's at the moment of the request. A failed read is a result, never an exception; any
 * other error is thrown.
 */
export async function readEpoch(client: JsonRpcClient): Promise<EpochRead> {
  try {
    const { epoch } = await readAnswer(client, "getEpochInfo", [COMMITMENT], epochInfoSchema, "the epoch")
    return { epoch: BigInt(epoch) }
  } catch (error) {
    if (!isFailedRead(error)) throw error
    return { failure: failureReason(error) }
  }
}

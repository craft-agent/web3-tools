import { z } from "zod"
import type { UserAction } from "./action"

const dex = z.enum(["", "spot"])

const MOVES = {
  usdSend: z.looseObject({
    type: z.literal("usdSend"),
    destination: z.string(),
    amount: z.string(),
    time: z.number().int(),
  }),
  spotSend: z.looseObject({
    type: z.literal("spotSend"),
    destination: z.string(),
    token: z.string(),
    amount: z.string(),
    time: z.number().int(),
  }),
  sendAsset: z.looseObject({
    type: z.literal("sendAsset"),
    destination: z.string(),
    sourceDex: dex,
    destinationDex: dex,
    token: z.string(),
    amount: z.string(),
    nonce: z.number().int(),
  }),
  usdClassTransfer: z.looseObject({
    type: z.literal("usdClassTransfer"),
    amount: z.string(),
    toPerp: z.boolean(),
    nonce: z.number().int(),
  }),
  sendToEvmWithData: z.looseObject({
    type: z.literal("sendToEvmWithData"),
    amount: z.string(),
    sourceDex: dex,
    destinationRecipient: z.string(),
    destinationChainId: z.number().int(),
    nonce: z.number().int(),
  }),
}

const MOVE = z.discriminatedUnion("type", [
  MOVES.usdSend,
  MOVES.spotSend,
  MOVES.sendAsset,
  MOVES.usdClassTransfer,
  MOVES.sendToEvmWithData,
])

/** The actions the venue's user signs: its sends, its transfer between balances and its withdrawal. */
export function isMoveAction({ type }: Record<string, unknown>): boolean {
  return typeof type === "string" && Object.hasOwn(MOVES, type)
}

/** A move as the venue reads it: the action, and the nonce it carries (`time` for a send of USDC or of a token). */
export type PostedMove = { action: UserAction; nonce: number }

/** The move the posted `action` holds, as the typed data it was signed over is made from; `undefined` when the venue cannot read it. */
export function readMove(action: Record<string, unknown>): PostedMove | undefined {
  const parsed = MOVE.safeParse(action)
  if (!parsed.success) return undefined
  const { time, nonce, ...fields } = parsed.data as typeof parsed.data & { time?: number; nonce?: number }
  // The fields the venue's own wire carries besides the action's are ignored where the typed data is made.
  return { action: fields as unknown as UserAction, nonce: (time ?? nonce)! }
}

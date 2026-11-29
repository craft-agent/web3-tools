import { z } from "zod"

/** An authority as the node parses an extension's state: an address, or null (also when absent) where none is set. */
export const authority = z.string().nullable().default(null)

/** A u64 as the node writes it in a string: 1 to 20 digits. */
export const digits = z.string().regex(/^\d{1,20}$/)

/** A u64 as the node writes it in an extension's state, a number or digits. */
export const amount = z.union([z.number().int().nonnegative(), digits]).transform((value) => BigInt(value))

import { z } from "zod"
import { ToolError } from "../errors"
import { parseDecimal, type Decimal } from "./decimal"

/** A figure of the venue: a decimal written as a string, which stays as written wherever it is returned. */
export const decimalAnswer = z.string().refine((text) => parseDecimal(text) !== null)

/** The exact value of a figure that {@link decimalAnswer} accepted. */
export function decimalOf(figure: string): Decimal {
  const value = parseDecimal(figure)
  if (value === null) throw new ToolError("internal_error", "A figure the answer's shape accepted is not a decimal.")
  return value
}

import { z } from "zod"
import { CCTP_FAST_FINALITY, CCTP_IRIS_API, CIRCLE_SERVICE_NAME } from "../chains/cctp"
import { hyperEvm } from "../chains/hyperevm"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ToolError } from "../errors"
import { HttpService } from "../http/client"
import type { ClientOptions } from "../rpc/client"

/** A rate is a count of basis points in decimal: digits, and a fraction when it has one. */
const RATE_PATTERN = /^(\d{1,9})(?:\.(\d{1,18}))?$/

/** Basis points in a whole: a rate of 1 takes a ten thousandth of the amount. */
const BASIS_POINTS = 10_000n

/** The rows of a quote, as far as picking one goes. */
const rowsAnswer = z.array(z.looseObject({ finalityThreshold: z.number() }))

/** The row of a fast transfer, as far as the fee is worked out from it. */
const fastRowAnswer = z.looseObject({
  minimumFee: z.union([z.number(), z.string()]),
  forwardFee: z.looseObject({ med: z.number().int().nonnegative() }),
})

function unexpected(what: string): ToolError {
  return new ToolError("upstream_error", `${CIRCLE_SERVICE_NAME} answered an unexpected ${what}.`)
}

/**
 * Circle's fee for burning `amount` (in USDC's smallest unit) at the rate `minimumFee` (basis points, as decimal text
 * that may be fractional) with the forwarding fee `forwardFee` (in the same unit): the rate's share of the amount,
 * rounded up, plus the forwarding fee. Exact, never in floats.
 */
export function circleFeeOf(amount: bigint, minimumFee: string, forwardFee: bigint): bigint {
  const match = RATE_PATTERN.exec(minimumFee)
  if (!match) throw unexpected("fee rate")
  const [, whole = "", fraction = ""] = match
  const denominator = BASIS_POINTS * 10n ** BigInt(fraction.length)
  const share = amount * BigInt(`${whole}${fraction}`)
  return (share + denominator - 1n) / denominator + forwardFee
}

/**
 * What Circle asks for a fast transfer of `amount` (in USDC's smallest unit) from the CCTP domain `sourceDomain` to
 * HyperEVM with a deposit to HyperCore, as its quote for the network gives it, in USDC's smallest unit. A failed
 * request is thrown as the HTTP client throws it, naming Circle and never its address; so is a quote that has no
 * fast row or whose row is of another shape, since a fee read as 0 would pass any ceiling.
 */
export async function readDepositFee(
  network: HyperliquidNetworkKey,
  sourceDomain: number,
  amount: bigint,
  options: ClientOptions = {},
): Promise<bigint> {
  const circle = new HttpService({ name: CIRCLE_SERVICE_NAME, base: CCTP_IRIS_API[network] }, options)
  const path = `/v2/burn/USDC/fees/${sourceDomain}/${hyperEvm(network).cctpDomain}`
  const rows = rowsAnswer.safeParse(
    await circle.getJson(path, { query: { forward: "true", hyperCoreDeposit: "true" } }),
  )
  if (!rows.success) throw unexpected("fee quote")
  const row = rows.data.find((entry) => entry.finalityThreshold === CCTP_FAST_FINALITY)
  if (row === undefined) {
    throw new ToolError(
      "upstream_error",
      `${CIRCLE_SERVICE_NAME}'s fee quote has no row for a fast transfer (finality ${CCTP_FAST_FINALITY}).`,
    )
  }
  const fast = fastRowAnswer.safeParse(row)
  if (!fast.success) throw unexpected("fee quote")
  const { minimumFee, forwardFee } = fast.data
  return circleFeeOf(amount, String(minimumFee), BigInt(forwardFee.med))
}

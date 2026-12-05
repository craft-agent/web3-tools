import { ME, accountRig } from "./read.account.fixtures"
import type { FillsResult } from "./read.fills.schema"
import type { LedgerResult } from "./read.ledger.schema"
import type { PaymentsResult } from "./read.payments.schema"
import type { PerformanceResult } from "./read.performance.schema"

/** A second and an hour in milliseconds, and the start of the windows the tests of history read. */
export const SECOND = 1000
export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const BASE = Date.UTC(2026, 5, 10)

/** `ms` as the ISO 8601 UTC time with milliseconds that the results of history give. */
export function isoMs(ms: number): string {
  return new Date(ms).toISOString()
}

/** The fake with the read tool on it, and the four methods of history as the tool answers them for `ME` unless told. */
export function historyRig() {
  const rig = accountRig()
  return {
    ...rig,
    fills: async (args: Record<string, unknown> = {}): Promise<FillsResult> =>
      (await rig.call("fills", { address: ME.shown, ...args })).fills!,
    payments: async (args: Record<string, unknown> = {}): Promise<PaymentsResult> =>
      (await rig.call("payments", { address: ME.shown, ...args })).payments!,
    ledger: async (args: Record<string, unknown> = {}): Promise<LedgerResult> =>
      (await rig.call("ledger", { address: ME.shown, ...args })).ledger!,
    performance: async (args: Record<string, unknown> = {}): Promise<PerformanceResult> =>
      (await rig.call("performance", { address: ME.shown, ...args })).performance!,
  }
}

/** The rows of `pages`, which come oldest page first, as one list. */
export function allRows<R extends { rows: unknown[] }>(pages: readonly R[]): R["rows"] {
  return pages.flatMap((page) => page.rows)
}

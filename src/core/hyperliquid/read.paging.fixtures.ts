import type { readRig } from "./read.fixtures"

type Rig = ReturnType<typeof readRig>

/** A minute and an hour in milliseconds, for the windows of a test. */
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

/** `ms` as the ISO 8601 UTC time to the second that results give. */
export function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
}

/** The bodies of the requests of one `type` the fake received, in order. */
export function bodiesOf(fake: Rig["fake"], type: string): Record<string, unknown>[] {
  return fake.requests
    .filter((request) => request.type === type)
    .map((request) => request.body as Record<string, unknown>)
}

/**
 * Every page of a read, from `args` on: each call after the first passes the last result's `next_cursor` with the same
 * arguments (without `end`), until it is null. Gives up after `most` pages, so a loop is a failure and not a hang.
 */
export async function readPages<R extends { next_cursor: string | null }>(
  read: (args: Record<string, unknown>) => Promise<R>,
  args: Record<string, unknown>,
  most = 50,
): Promise<R[]> {
  const pages = [await read(args)]
  const { end: _end, ...rest } = args
  while (pages[pages.length - 1]!.next_cursor !== null) {
    if (pages.length >= most) throw new Error(`More than ${most} pages`)
    pages.push(await read({ ...rest, cursor: pages[pages.length - 1]!.next_cursor }))
  }
  return pages
}

/** The rows of `pages`, which come newest page first, as one list oldest first. */
export function rowsOldestFirst<R extends { rows: unknown[][] }>(pages: readonly R[]): R["rows"] {
  return [...pages].reverse().flatMap((page) => page.rows)
}

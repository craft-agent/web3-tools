import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Grant } from "../grant/model"
import { addGrant } from "../grant/store"
import { cleanOrderRigs, makeOrderRig, orderArgs, type OrderRig } from "./order.testing"
import type { VenueToolRig } from "./venue.rig"
import { OWNER } from "./write.fixtures"

/** The key the rigs' grants are signed with, and the time they are checked at. */
export const GRANT_KEY = Buffer.alloc(32, 7)
const NOW = new Date("2026-06-01T12:00:00Z")

/** The request types that only a measure makes. */
export const MEASURING_READS = ["activeAssetData", "clearinghouseState", "frontendOpenOrders"]

const bases: string[] = []

/** Removes the rigs and the grant directories the tests made. */
export async function cleanGrantRigs(): Promise<void> {
  cleanOrderRigs()
  await Promise.all(bases.splice(0).map((base) => rm(base, { recursive: true, force: true })))
}

/**
 * What `orderArgs()` measures as on a fresh rig: BTC's mark is 100.2, above the order's price of 100, so a size of 1 is
 * worth 100.2, which is 101 whole units; the account holds nothing and has the default leverage of 20.
 */
export const BASE_MEASURE = { market: "testnet/perp/BTC", notional: 101, leverage: 20, exposure: 101 }

/**
 * `rig` made to run its calls while no one can be asked, with a grant over its tool that covers any target and sets
 * `bounds` (`null` for no grant at all).
 */
export async function grantTo<Rig extends Pick<VenueToolRig<any, any>, "ctx" | "tool">>(
  rig: Rig,
  bounds: Grant["bounds"] | null,
  overrides: Partial<Grant> = {},
): Promise<Rig> {
  const base = await mkdtemp(join(tmpdir(), "order-grants-"))
  bases.push(base)
  const grants = { unattended: true, dir: join(base, "grants"), key: GRANT_KEY, now: () => NOW }
  rig.ctx = { ...rig.ctx, grants }
  if (bounds !== null) {
    await addGrant(grants, {
      id: "g1",
      tool: rig.tool.id,
      targets: ["*"],
      bounds,
      rate: null,
      created_at: "2026-05-31T12:00:00Z",
      expires_at: "2026-06-30T12:00:00Z",
      reason: "my own bot's orders",
      ...overrides,
    })
  }
  return rig
}

/** A rig of the order tool whose calls run while no one can be asked, with a grant that covers any target and sets `bounds`. */
export function grantedRig(bounds: Grant["bounds"] | null, overrides: Partial<Grant> = {}): Promise<OrderRig> {
  return grantTo(makeOrderRig(), bounds, overrides)
}

/** The measure of a call, as the grant check takes it. */
export async function measureCall(
  rig: OrderRig,
  changes: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return rig.tool.measure!(rig.tool.input.parse(orderArgs(changes)), rig.ctx) as Promise<Record<string, unknown>>
}

/** The info requests the fake received, by type, in order. */
export function infoTypes(rig: Pick<VenueToolRig<any, any>, "fake">): (string | undefined)[] {
  return rig.fake.requests.filter((request) => request.path === "/info").map((request) => request.type)
}

/** Gives the wallet `main` a position in `coin` worth `value`, long unless `size` is negative. */
export function hold(rig: OrderRig, coin: string, value: string, size = "1"): void {
  rig.fake.testnet.account(OWNER).addPosition(coin, { size, value })
}

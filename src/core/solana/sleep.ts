import { setTimeout as delay } from "node:timers/promises"
import type { Sleep } from "../write/wait"

/** How a pause is made: as the dependencies say, else with a timer that a cancellation cuts short. */
export function sleepOf({ sleep }: { readonly sleep?: Sleep }): Sleep {
  return sleep ?? ((ms, signal) => delay(ms, undefined, { signal }))
}

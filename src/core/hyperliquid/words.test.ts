import { afterEach, describe, expect, test } from "bun:test"
import { templatePlaceholders, wholeCallDescription } from "../describe"
import { translator, type Words } from "../words"
import { addMarkets } from "./cancel.fixtures"
import { CLOID_1, cancelArgs, cleanCancelRigs, makeCancelRig } from "./cancel.testing"
import { leverageArgs, makeLeverageRig, marginArgs } from "./leverage.testing"
import { OID_GOLD, OID_SPOT, makeModifyRig, modifyArgs } from "./modify.testing"
import { cleanOrderRigs, makeOrderRig, orderArgs } from "./order.testing"
import { makeReduceRig, reduceArgs, tpslArgs } from "./reduce.testing"
import type { VenueToolRig } from "./venue.rig"
import { HYPERLIQUID_TRANSLATIONS } from "./words"
import { OWNER } from "./write.fixtures"

afterEach(() => {
  cleanCancelRigs()
  cleanOrderRigs()
})

const JA = HYPERLIQUID_TRANSLATIONS.ja as Words

/** Every English word and template of the prompt `args` draw: the tool's title and intent, its headline, the labels, the value templates and the text's label. */
async function wordsOf(rig: Pick<VenueToolRig<any, any>, "tool" | "ctx">, args: unknown): Promise<string[]> {
  const description = await wholeCallDescription(rig.tool, args, rig.ctx)
  if (!description) throw new Error("no description")
  const values = description.facts.flatMap(({ value }) => (typeof value === "string" ? [] : [value.text]))
  return [
    rig.tool.title,
    rig.tool.intent ?? "",
    ...(description.headline ? [description.headline.text] : []),
    ...description.facts.map(({ label }) => label),
    ...values,
    ...(description.text ? [description.text.label] : []),
  ]
}

async function cancelWords(): Promise<string[]> {
  const rig = makeCancelRig()
  addMarkets(rig)
  const calls = [
    cancelArgs(),
    cancelArgs({ oids: [1001] }),
    cancelArgs({ oids: undefined, cloids: [CLOID_1] }),
    cancelArgs({ coin: "xyz:GOLD", oids: [3001] }),
    cancelArgs({ coin: "@107", oids: [3002] }),
  ]
  return (await Promise.all(calls.map((args) => wordsOf(rig, args)))).flat()
}

async function orderWords(): Promise<string[]> {
  const rig = makeOrderRig()
  const calls = [
    orderArgs(),
    orderArgs({ tif: "alo", price: "99" }),
    orderArgs({ tif: "ioc", price: "101", side: "sell", tp: "90", sl: "110" }),
    orderArgs({ tp: "110", sl: "90" }),
    orderArgs({ type: "market", price: "101" }),
    orderArgs({ coin: "xyz:GOLD" }),
    orderArgs({ coin: "@107", price: "1.4", size: "10" }),
  ]
  return (await Promise.all(calls.map((args) => wordsOf(rig, args)))).flat()
}

async function reduceWords(): Promise<string[]> {
  const rig = makeReduceRig()
  const calls = [
    reduceArgs(),
    reduceArgs({ kind: "limit", price: "101" }),
    reduceArgs({ kind: "limit", price: "101", tif: "alo" }),
    reduceArgs({ kind: "limit", price: "101", tif: "ioc" }),
    reduceArgs({ coin: "ETH", side: "buy", size: "3", price: "101" }),
    tpslArgs(),
    tpslArgs({ coin: "ETH", side: "buy", size: "3", tp: "90", sl: "110" }),
    tpslArgs({ coin: "xyz:GOLD", size: "1.5" }),
  ]
  return (await Promise.all(calls.map((args) => wordsOf(rig, args)))).flat()
}

/** Every combination of side, time in force and reduce-only the modify prompt words, as an open order each, modified by id and by client id. */
async function modifyWords(): Promise<string[]> {
  const rig = makeModifyRig()
  const account = rig.fake.testnet.account(OWNER)
  const calls: Record<string, unknown>[] = [modifyArgs(), modifyArgs({ oid: undefined, cloid: CLOID_1 })]
  for (const side of ["B", "A"] as const) {
    for (const tif of ["Gtc", "Alo", "Ioc"]) {
      for (const reduceOnly of [false, true]) {
        const oid = 2000 + calls.length
        account.addOpenOrder({ coin: "BTC", side, price: "100", size: "1", oid, tif, reduceOnly })
        calls.push(modifyArgs({ oid, price: "99.5" }))
      }
    }
  }
  calls.push(
    modifyArgs({ coin: "xyz:GOLD", oid: OID_GOLD }),
    modifyArgs({ coin: "@107", oid: OID_SPOT, price: "1.5", size: "10" }),
  )
  return (await Promise.all(calls.map((args) => wordsOf(rig, args)))).flat()
}

/** A leverage set in each mode and margin added and removed, on the venue's own dex and on a builder dex's collateral token. */
async function leverageWords(): Promise<string[]> {
  const rig = makeLeverageRig()
  const calls = [
    leverageArgs(),
    leverageArgs({ mode: "isolated" }),
    marginArgs(),
    marginArgs({ direction: "remove" }),
    marginArgs({ coin: "iso:ONLY" }),
  ]
  return (await Promise.all(calls.map((args) => wordsOf(rig, args)))).flat()
}

async function promptWords(): Promise<Set<string>> {
  return new Set([
    ...(await cancelWords()),
    ...(await orderWords()),
    ...(await reduceWords()),
    ...(await modifyWords()),
    ...(await leverageWords()),
  ])
}

describe("the Japanese words of the cancel, order, reduce, modify and leverage prompts", () => {
  test("every word and template a prompt can draw has a Japanese entry that keeps its placeholders", async () => {
    const english = await promptWords()
    expect(english.size).toBeGreaterThan(10)
    for (const text of english) {
      expect(Object.hasOwn(JA, text), text).toBe(true)
      expect(templatePlaceholders(JA[text]!), text).toEqual(templatePlaceholders(text))
    }
  })

  test("the order prompt draws every word of its own", async () => {
    const english = new Set(await orderWords())
    for (const text of [
      "Place a Hyperliquid order",
      "Buy {size} {coin} on {network}",
      "Sell {size} {coin} on {network}",
      "Take profit",
      "Stop loss",
      "increase",
      "market, fills now or not at all",
      "limit, post only",
      "at {price} at the worst",
      "triggers at {trigger}, fills up to {price}",
      "{notional} {token}",
    ]) {
      expect(english.has(text), text).toBe(true)
    }
  })

  test("the reduce prompt draws every word of its own", async () => {
    const english = new Set(await reduceWords())
    for (const text of [
      "Reduce a Hyperliquid position",
      "Reduce {coin} by {size} on {network}",
      "Side",
      "reduce",
      "close, fills now or not at all",
      "reduce-only limit, good till canceled",
      "reduce-only limit, post only",
      "reduce-only limit, fills now or not at all",
      "take profit and stop loss on the position",
      "sell, reducing a long",
      "buy, reducing a short",
      "triggers at {trigger}, fills up to {price}",
    ]) {
      expect(english.has(text), text).toBe(true)
    }
  })

  test("the modify prompt draws every word of its own, the twelve ways an order reads included", async () => {
    const english = new Set(await modifyWords())
    for (const text of [
      "Modify a Hyperliquid order",
      "Modify an order on {coin} on {network}",
      "Replaces",
      "order {oid}",
      "client order {cloid}",
      "reduce",
      "increase",
    ]) {
      expect(english.has(text), text).toBe(true)
    }
    const orders = [...english].filter((text) => /^(buy|sell) limit, /.test(text))
    expect(orders).toHaveLength(12)
  })

  test("the leverage prompt draws every word of its own", async () => {
    const english = new Set(await leverageWords())
    for (const text of [
      "Set Hyperliquid leverage or margin",
      "Set the leverage of {coin} on {network}",
      "Change the isolated margin of {coin} on {network}",
      "Change",
      "reduce",
      "increase",
      "set leverage to {leverage}x, cross",
      "set leverage to {leverage}x, isolated",
      "add {amount} {token} to the isolated margin",
      "remove {amount} {token} from the isolated margin",
    ]) {
      expect(english.has(text), text).toBe(true)
    }
  })

  test("the table holds nothing the prompts no longer draw", async () => {
    const english = await promptWords()
    expect(Object.keys(JA).filter((text) => !english.has(text))).toEqual([])
  })

  test("a translator takes each entry as it is, none dropped for its placeholders or length", () => {
    const ja = translator(HYPERLIQUID_TRANSLATIONS, "ja")
    for (const [text, translation] of Object.entries(JA)) expect(ja.template(text), text).toBe(translation)
  })
})

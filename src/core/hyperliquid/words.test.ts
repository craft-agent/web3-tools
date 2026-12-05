import { afterEach, describe, expect, test } from "bun:test"
import { templatePlaceholders, wholeCallDescription } from "../describe"
import { translator, type Words } from "../words"
import { addMarkets } from "./cancel.fixtures"
import { CLOID_1, cancelArgs, cleanCancelRigs, makeCancelRig } from "./cancel.testing"
import { cleanOrderRigs, makeOrderRig, orderArgs } from "./order.testing"
import type { VenueToolRig } from "./venue.rig"
import { HYPERLIQUID_TRANSLATIONS } from "./words"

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

async function promptWords(): Promise<Set<string>> {
  return new Set([...(await cancelWords()), ...(await orderWords())])
}

describe("the Japanese words of the cancel and order prompts", () => {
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

  test("the table holds nothing the prompts no longer draw", async () => {
    const english = await promptWords()
    expect(Object.keys(JA).filter((text) => !english.has(text))).toEqual([])
  })

  test("a translator takes each entry as it is, none dropped for its placeholders or length", () => {
    const ja = translator(HYPERLIQUID_TRANSLATIONS, "ja")
    for (const [text, translation] of Object.entries(JA)) expect(ja.template(text), text).toBe(translation)
  })
})

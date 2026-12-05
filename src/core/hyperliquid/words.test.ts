import { afterEach, describe, expect, test } from "bun:test"
import { templatePlaceholders, wholeCallDescription } from "../describe"
import { translator, type Words } from "../words"
import { addMarkets } from "./cancel.fixtures"
import { CLOID_1, cancelArgs, cleanCancelRigs, makeCancelRig, type CancelRig } from "./cancel.testing"
import { HYPERLIQUID_TRANSLATIONS } from "./words"

afterEach(cleanCancelRigs)

const JA = HYPERLIQUID_TRANSLATIONS.ja as Words

/** Every English word and template of the prompt `args` draw: the tool's title and intent, its headline, the labels, the value templates and the text's label. */
async function wordsOf(rig: CancelRig, args: unknown): Promise<string[]> {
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

async function cancelWords(): Promise<Set<string>> {
  const rig = makeCancelRig()
  addMarkets(rig)
  const calls = [
    cancelArgs(),
    cancelArgs({ oids: [1001] }),
    cancelArgs({ oids: undefined, cloids: [CLOID_1] }),
    cancelArgs({ coin: "xyz:GOLD", oids: [3001] }),
    cancelArgs({ coin: "@107", oids: [3002] }),
  ]
  const words: string[] = []
  for (const args of calls) words.push(...(await wordsOf(rig, args)))
  return new Set(words)
}

describe("the Japanese words of the cancel prompt", () => {
  test("every word and template the prompt can draw has a Japanese entry that keeps its placeholders", async () => {
    const english = await cancelWords()
    expect(english.size).toBeGreaterThan(10)
    for (const text of english) {
      expect(Object.hasOwn(JA, text), text).toBe(true)
      expect(templatePlaceholders(JA[text]!), text).toEqual(templatePlaceholders(text))
    }
  })

  test("the table holds nothing the prompt no longer draws", async () => {
    const english = await cancelWords()
    expect(Object.keys(JA).filter((text) => !english.has(text))).toEqual([])
  })

  test("a translator takes each entry as it is, none dropped for its placeholders or length", () => {
    const ja = translator(HYPERLIQUID_TRANSLATIONS, "ja")
    for (const [text, translation] of Object.entries(JA)) expect(ja.template(text), text).toBe(translation)
  })
})

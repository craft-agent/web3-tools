import { describe, expect, test } from "bun:test"
import { EVM_TRANSLATIONS } from "./core/evm/words"
import { FACT_TRANSLATIONS } from "./core/facts"
import { HYPERLIQUID_TRANSLATIONS } from "./core/hyperliquid/words"
import { SOLANA_TRANSLATIONS } from "./core/solana/words"
import { ALL_TRANSLATIONS } from "./words"

describe("ALL_TRANSLATIONS", () => {
  test("holds the shared fact words in Japanese", () => {
    expect(ALL_TRANSLATIONS.ja).toMatchObject(FACT_TRANSLATIONS.ja!)
    expect(ALL_TRANSLATIONS.ja!.Size).toBe("サイズ")
  })

  test("holds the words of the EVM sends in Japanese", () => {
    expect(ALL_TRANSLATIONS.ja).toMatchObject(EVM_TRANSLATIONS.ja!)
    expect(ALL_TRANSLATIONS.ja!.Recipient).toBe("受取人")
  })

  test("holds the words of the Hyperliquid cancel in Japanese", () => {
    expect(ALL_TRANSLATIONS.ja).toMatchObject(HYPERLIQUID_TRANSLATIONS.ja!)
    expect(ALL_TRANSLATIONS.ja!["Order ids"]).toBe("注文 ID")
  })

  test("holds the words of the Solana sends in Japanese", () => {
    expect(ALL_TRANSLATIONS.ja).toMatchObject(SOLANA_TRANSLATIONS.ja!)
    expect(ALL_TRANSLATIONS.ja!["Token account"]).toBe("トークンアカウント")
  })
})

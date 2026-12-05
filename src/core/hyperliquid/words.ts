import type { Translations } from "../words"

/**
 * The translations of the words of `web3_hyperliquid_cancel`'s prompt: its title and intent, headline templates, fact
 * labels, value templates and text labels, each keyed by the English text the code writes. A translated template
 * holds the placeholders of the English one.
 */
export const HYPERLIQUID_TRANSLATIONS: Translations = {
  ja: {
    "Cancel Hyperliquid orders": "Hyperliquid の注文のキャンセル",
    "About to cancel orders on Hyperliquid": "Hyperliquid の注文をキャンセルしようとしています",

    "Cancel {count} order on {network}": "{network} の注文 {count} 件をキャンセル",
    "Cancel {count} orders on {network}": "{network} の注文 {count} 件をキャンセル",

    Effect: "影響",
    Market: "マーケット",
    Orders: "注文",

    reduce: "エクスポージャーを減らす",
    "{coin} (perp)": "{coin}（perp）",
    "{coin} (perp on the dex {dex})": "{coin}（ビルダー dex {dex} の perp）",
    "{coin} (spot)": "{coin}（現物）",
    "{count} order": "{count} 件",
    "{count} orders": "{count} 件",

    "Order ids": "注文 ID",
    "Client order ids": "クライアント注文 ID",
  },
}

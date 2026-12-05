import type { Translations } from "../words"

/**
 * The translations of the words of the Hyperliquid write tools' prompts (`web3_hyperliquid_cancel` and
 * `web3_hyperliquid_order`): their titles and intents, headline templates, fact labels, value templates and text
 * labels, each keyed by the English text the code writes. A translated template holds the placeholders of the English
 * one.
 */
export const HYPERLIQUID_TRANSLATIONS: Translations = {
  ja: {
    "Cancel Hyperliquid orders": "Hyperliquid の注文のキャンセル",
    "About to cancel orders on Hyperliquid": "Hyperliquid の注文をキャンセルしようとしています",
    "Place a Hyperliquid order": "Hyperliquid の注文の発注",
    "About to place an order on Hyperliquid": "Hyperliquid に注文を出そうとしています",

    "Cancel {count} order on {network}": "{network} の注文 {count} 件をキャンセル",
    "Cancel {count} orders on {network}": "{network} の注文 {count} 件をキャンセル",
    "Buy {size} {coin} on {network}": "{network} で {coin} を {size} 買う",
    "Sell {size} {coin} on {network}": "{network} で {coin} を {size} 売る",

    Effect: "影響",
    Market: "マーケット",
    Orders: "注文",
    Order: "注文の種類",
    Price: "価格",
    "Take profit": "利確",
    "Stop loss": "損切り",
    Size: "サイズ",
    Notional: "注文金額",

    reduce: "エクスポージャーを減らす",
    increase: "エクスポージャーを増やす",
    "{coin} (perp)": "{coin}（perp）",
    "{coin} (perp on the dex {dex})": "{coin}（ビルダー dex {dex} の perp）",
    "{coin} (spot)": "{coin}（現物）",
    "{count} order": "{count} 件",
    "{count} orders": "{count} 件",
    "market, fills now or not at all": "成行、すぐに約定しなければ取り消し",
    "limit, good till canceled": "指値、キャンセルするまで有効",
    "limit, post only": "指値、ポストオンリー",
    "limit, fills now or not at all": "指値、すぐに約定しなければ取り消し",
    "at {price} or better": "{price} かそれより有利な価格で",
    "at {price} at the worst": "最悪でも {price} で",
    "triggers at {trigger}, fills down to {price}": "{trigger} で発動し、{price} まで下げて約定",
    "triggers at {trigger}, fills up to {price}": "{trigger} で発動し、{price} まで上げて約定",
    "{size} {coin}": "{size} {coin}",
    "{notional} {token}": "{notional} {token}",

    "Order ids": "注文 ID",
    "Client order ids": "クライアント注文 ID",
  },
}

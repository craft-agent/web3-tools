import { hyperliquidNetwork } from "../chains/hyperliquid"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { choice, flag, invalid, UINT32_MAX, wholeNumber, wireAddress, wireNumber, wireToken } from "./action"
import type { UserAction, WireAction } from "./action"
import type { TypedData, TypedField, TypedFieldType } from "./typed"

/** The chain id the venue has a user sign under, whatever the network: Arbitrum Sepolia's. */
const SIGNATURE_CHAIN_ID = 0x66eee

/** The same id as the wire's `signatureChainId` writes it. */
const SIGNATURE_CHAIN_ID_HEX = `0x${SIGNATURE_CHAIN_ID.toString(16)}`

/** The EIP-712 domain of every user-signed action. */
const USER_SIGNED_DOMAIN = { name: "HyperliquidSignTransaction", version: "1", chainId: SIGNATURE_CHAIN_ID }

const DEXS = ["", "spot"] as const

/** What `sendToEvmWithData` always carries: the package sends USDC, as hex, with the gas the bridge needs and no data. */
const SEND_TO_EVM_TOKEN = "USDC"
const SEND_TO_EVM_ENCODING = "hex"
const SEND_TO_EVM_GAS_LIMIT = 200000
const SEND_TO_EVM_DATA = "0x"

/** The typed struct of a kind of action: its name, and its fields after `hyperliquidChain`, which every one starts with. */
type UserForm = { primaryType: string; fields: readonly TypedField[] }

function form(primaryType: string, ...fields: readonly (readonly [string, TypedFieldType])[]): UserForm {
  return {
    primaryType: `HyperliquidTransaction:${primaryType}`,
    fields: [
      { name: "hyperliquidChain", type: "string" },
      ...fields.map(([name, type]): TypedField => ({ name, type })),
    ],
  }
}

const USER_FORMS: Record<UserAction["type"], UserForm> = {
  usdSend: form("UsdSend", ["destination", "string"], ["amount", "string"], ["time", "uint64"]),
  spotSend: form("SpotSend", ["destination", "string"], ["token", "string"], ["amount", "string"], ["time", "uint64"]),
  usdClassTransfer: form("UsdClassTransfer", ["amount", "string"], ["toPerp", "bool"], ["nonce", "uint64"]),
  sendAsset: form(
    "SendAsset",
    ["destination", "string"],
    ["sourceDex", "string"],
    ["destinationDex", "string"],
    ["token", "string"],
    ["amount", "string"],
    ["fromSubAccount", "string"],
    ["nonce", "uint64"],
  ),
  sendToEvmWithData: form(
    "SendToEvmWithData",
    ["token", "string"],
    ["amount", "string"],
    ["sourceDex", "string"],
    ["destinationRecipient", "string"],
    ["addressEncoding", "string"],
    ["destinationChainId", "uint32"],
    ["gasLimit", "uint64"],
    ["data", "bytes"],
    ["nonce", "uint64"],
  ),
}

/** The wire object of `action` before the signature chain and the venue's chain are added, its keys in the venue's order. */
function wireOf(action: UserAction, nonce: number): WireAction {
  switch (action.type) {
    case "usdSend":
      return {
        destination: wireAddress(action.destination, "a destination"),
        amount: wireNumber(action.amount, "an amount"),
        time: nonce,
        type: "usdSend",
      }
    case "spotSend":
      return {
        destination: wireAddress(action.destination, "a destination"),
        amount: wireNumber(action.amount, "an amount"),
        token: wireToken(action.token),
        time: nonce,
        type: "spotSend",
      }
    case "usdClassTransfer":
      return {
        type: "usdClassTransfer",
        amount: wireNumber(action.amount, "an amount"),
        toPerp: flag(action.toPerp, "a direction"),
        nonce,
      }
    case "sendAsset":
      return {
        type: "sendAsset",
        destination: wireAddress(action.destination, "a destination"),
        sourceDex: choice(action.sourceDex, DEXS, "a source dex"),
        destinationDex: choice(action.destinationDex, DEXS, "a destination dex"),
        token: wireToken(action.token),
        amount: wireNumber(action.amount, "an amount"),
        fromSubAccount: "",
        nonce,
      }
    case "sendToEvmWithData":
      return {
        type: "sendToEvmWithData",
        token: SEND_TO_EVM_TOKEN,
        amount: wireNumber(action.amount, "an amount"),
        sourceDex: choice(action.sourceDex, DEXS, "a source dex"),
        destinationRecipient: wireAddress(action.destinationRecipient, "a recipient"),
        addressEncoding: SEND_TO_EVM_ENCODING,
        destinationChainId: wholeNumber(action.destinationChainId, "a destination chain id", 0, UINT32_MAX),
        gasLimit: SEND_TO_EVM_GAS_LIMIT,
        data: SEND_TO_EVM_DATA,
        nonce,
      }
    default:
      throw invalid("is of a kind the package does not sign.")
  }
}

/**
 * The wire object of a user-signed action, with the `signatureChainId` and the
 * `hyperliquidChain` of `network` after its own keys, and the typed data the
 * user signs for it: the wire's values under the names of the struct's fields,
 * which leave out `type` and `signatureChainId`. A field that fails its checks
 * is `invalid_argument`.
 */
export function userSignedAction(
  action: UserAction,
  nonce: number,
  network: HyperliquidNetworkKey,
): { wire: WireAction; typed: TypedData } {
  const kind = Object.hasOwn(USER_FORMS, action.type) ? USER_FORMS[action.type] : undefined
  if (kind === undefined) throw invalid("is of a kind the package does not sign.")
  const wire: WireAction = {
    ...wireOf(action, nonce),
    signatureChainId: SIGNATURE_CHAIN_ID_HEX,
    hyperliquidChain: hyperliquidNetwork(network).testnet ? "Testnet" : "Mainnet",
  }
  const message = Object.fromEntries(kind.fields.map((field) => [field.name, wire[field.name]]))
  return { wire, typed: { domain: USER_SIGNED_DOMAIN, primaryType: kind.primaryType, fields: kind.fields, message } }
}

import { parseUnits } from "../amount"
import { HYPERLIQUID_BRIDGE_ADDRESSES } from "../chains/evm"
import { parseEvmAddress } from "../evm/address"
import type { MoveArgs, TransferSide } from "./move.schema"
import { TRANSFER_SIDES } from "./move.schema"
import { refusal } from "./order.refusal"

const ZERO_ADDRESS = `0x${"0".repeat(40)}`

/** A spot token's id as a call writes it: `0x` and 32 lower case hex digits. */
const TOKEN_ID_PATTERN = /^0x[0-9a-f]{32}$/

/** A withdrawal asked for: USDC to `to` on the EVM chain `chain`, the forwarding fee at most `maxFee` in USDC's smallest unit. */
export type WithdrawRequest = { kind: "withdraw"; amount: string; chain: string; to: string; maxFee: bigint }

/** A send asked for: to the Hyperliquid account `to`; `tokenId` is the spot token's, `undefined` for USDC. */
export type SendRequest = { kind: "send"; amount: string; to: string; tokenId: string | undefined }

/** A transfer asked for: USDC to the account's own `to` balance. */
export type TransferRequest = { kind: "transfer"; amount: string; to: TransferSide }

/** What the arguments ask for, once each kind has what it needs and nothing else. */
export type MoveRequest = WithdrawRequest | SendRequest | TransferRequest

/** The checksum form of `text`, an address a call gave as 0x and hex digits; a name or anything else is refused, naming `what`. */
export function evmAddressOf(text: string, what: string): string {
  if (!/^0x/i.test(text)) throw refusal(`The ${what} must be a 0x address, not a name; give the address.`)
  return parseEvmAddress(text)
}

/**
 * Refuses a recipient no move can mean, whatever it is: the zero address, where funds are burned, and the venue's old
 * bridge, where they are lost.
 */
export function refuseDeadEnd(recipient: string): void {
  const lower = recipient.toLowerCase()
  if (lower === ZERO_ADDRESS) {
    throw refusal(
      "The recipient is the zero address, where funds are burned; give the address that should receive them.",
    )
  }
  if (HYPERLIQUID_BRIDGE_ADDRESSES.some((bridge) => bridge.address.toLowerCase() === lower)) {
    throw refusal(
      "The recipient is Hyperliquid's deprecated deposit bridge, and funds sent there are lost; give the address of a wallet.",
    )
  }
}

/** Whether the call gave a value for the argument. */
function given(value: unknown): boolean {
  return value !== undefined
}

function withdrawRequest({ amount, chain, to, max_fee, token }: MoveArgs): WithdrawRequest {
  if (given(token)) throw refusal("`token` is for a `send`; a `withdraw` always moves USDC, so leave it out.")
  if (chain === undefined || to === undefined || max_fee === undefined) {
    throw refusal("A `withdraw` needs `chain`, `to` and `max_fee`.")
  }
  return { kind: "withdraw", amount, chain, to, maxFee: parseUnits(max_fee, "max_fee") }
}

function sendRequest({ amount, chain, to, max_fee, token }: MoveArgs): SendRequest {
  if (given(chain) || given(max_fee)) {
    throw refusal(
      "`chain` and `max_fee` are for a `withdraw`; a `send` takes `to`, `amount` and optionally `token`, so leave them out.",
    )
  }
  if (to === undefined) throw refusal("A `send` needs `to`: the destination's Hyperliquid account.")
  if (token !== undefined && !TOKEN_ID_PATTERN.test(token)) {
    throw refusal("`token` must be a spot token's id, `0x` and 32 lower case hex digits, never a name.")
  }
  return { kind: "send", amount, to, tokenId: token }
}

function transferRequest({ amount, chain, to, max_fee, token }: MoveArgs): TransferRequest {
  if (given(chain) || given(max_fee) || given(token)) {
    throw refusal(
      "`chain`, `max_fee` and `token` belong to other kinds; a `transfer` takes `to` and `amount` only, so leave them out.",
    )
  }
  const side = TRANSFER_SIDES.find((entry) => entry === to)
  if (side === undefined)
    throw refusal("A `transfer` needs `to` to be `perp` or `spot`: the balance the USDC moves to.")
  return { kind: "transfer", amount, to: side }
}

/** The arguments as a request; one that does not go with its kind (a field the kind does not take, or one it needs left out) is refused. */
export function requestOf(args: MoveArgs): MoveRequest {
  if (args.kind === "withdraw") return withdrawRequest(args)
  return args.kind === "send" ? sendRequest(args) : transferRequest(args)
}

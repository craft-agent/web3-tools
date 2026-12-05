import { CCTP_FAST_FINALITY } from "../chains/cctp"
import { hyperEvm } from "../chains/hyperevm"
import type { HyperliquidNetworkKey } from "../chains/hyperliquid"
import { addressWord } from "../evm/abi"
import { encodeCall } from "../evm/abi.codec"
import { parseSignature } from "../evm/abi.signature"
import { hookData, type HookBalance } from "./hook"

/**
 * TokenMessengerV2's burn that carries a hook, which Circle's forwarder reads on HyperEVM: its parameters are `amount`,
 * `destinationDomain`, `mintRecipient`, `burnToken`, `destinationCaller`, `maxFee`, `minFinalityThreshold` and `hookData`.
 */
const DEPOSIT_FOR_BURN_WITH_HOOK = parseSignature(
  "depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)",
)

/** What a deposit's burn is made of: the network credited, the source chain's USDC, the amount, Circle's fee ceiling, and who is credited where. */
export type DepositCallInput = {
  /** The Hyperliquid network credited, whose HyperEVM the mint goes to. */
  network: HyperliquidNetworkKey
  /** The source chain's USDC, which is burned. */
  usdc: string
  /** The amount burned, in USDC's smallest unit. */
  amount: bigint
  /** The most Circle's fee may be, in USDC's smallest unit: the burn's own `maxFee`. */
  maxCircleFee: bigint
  /** The Hyperliquid account credited. */
  account: string
  /** The balance of that account credited. */
  balance: HookBalance
}

/**
 * The calldata of `depositForBurnWithHook` for HyperEVM's CCTP domain: the mint's recipient and the destination's
 * caller are both Circle's forwarder on that network's HyperEVM (from the table, never from a caller), the finality
 * asked is the fast one, and the hook names `account` and `balance`.
 */
export function depositForBurnCall({
  network,
  usdc,
  amount,
  maxCircleFee,
  account,
  balance,
}: DepositCallInput): string {
  const { cctpDomain, cctpForwarder } = hyperEvm(network)
  const forwarder = `0x${addressWord(cctpForwarder)}`
  return encodeCall(DEPOSIT_FOR_BURN_WITH_HOOK, [
    String(amount),
    cctpDomain,
    forwarder,
    usdc,
    forwarder,
    String(maxCircleFee),
    CCTP_FAST_FINALITY,
    hookData(account, balance),
  ])
}

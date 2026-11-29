import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex } from "./abi"
import { readMany, type CallResult } from "./multicall"
import { wordOf } from "./read.address.standards"
import { decodeSymbol, MAX_TOKEN_DECIMALS } from "./reads"
import { DECIMALS_CALL, SYMBOL_CALL } from "./views"

/** What a token declares of itself: text its deployer chose, and its decimals; `null` for what it did not answer. */
export type TokenLabel = { symbol: string | null; decimals: number | null }

/** The text `result` answered as an ABI string or `bytes32`; `null` for a revert, nothing or what does not decode. */
export function textOf(result: CallResult | undefined): string | null {
  const bytes = result?.ok ? bytesOfHex(result.data) : undefined
  return bytes ? decodeSymbol(bytes) : null
}

/** The decimals `result` answered; `null` for a revert, less than a word, or more than a token has. */
export function decimalsOf(result: CallResult | undefined): number | null {
  const decimals = wordOf(result)
  return decimals === undefined || decimals > MAX_TOKEN_DECIMALS ? null : Number(decimals)
}

/**
 * The symbol and decimals each of `tokens` declares, in order, from one batch of reads at `block` (a block number
 * as hex, or `latest`). What a token does not answer is `null`: its amounts are then shown in their smallest unit.
 */
export async function readTokenLabels(
  client: JsonRpcClient,
  chain: EvmChain,
  tokens: readonly string[],
  block: string,
): Promise<TokenLabel[]> {
  const calls = tokens.flatMap((to) => [SYMBOL_CALL, DECIMALS_CALL].map((data) => ({ to, data })))
  const results = await readMany(client, chain, calls, block)
  return tokens.map((_, index) => ({
    symbol: textOf(results[2 * index]),
    decimals: decimalsOf(results[2 * index + 1]),
  }))
}

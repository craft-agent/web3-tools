import type { z } from "zod"
import { formatAmount } from "../amount"
import { evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { lookupVerified } from "./abi.sources"
import { atBlock, resolveBlock, type BlockArg } from "./block"
import { readMany } from "./multicall"
import { wordOf, readStandards } from "./read.address.standards"
import { lookupSummary } from "./read.decode"
import { contractPrice } from "./read.price"
import { required, resolveSubject } from "./read.subject"
import { decimalsOf, textOf } from "./read.token.facts"
import type { tokenResultSchema } from "./read.token.schema"
import { hasCode, LATEST_BLOCK } from "./reads"
import { DECIMALS_CALL, NAME_CALL, SYMBOL_CALL, TOTAL_SUPPLY_CALL } from "./views"

/** What `token` takes: the chain, the contract (an address or an ENS name) and the block it is read at. */
export type TokenArgs = { chain?: string; token?: string; block?: BlockArg }

type TokenResult = z.output<typeof tokenResultSchema>

/**
 * What a token contract is at one block: the standards it follows (as `address` finds them), its name, symbol,
 * decimals and total supply (what the contract declares, returned as it is), what the verified sources say of it
 * and its CoinGecko price (none on a testnet). Every chain read is at the one block the result names. An address
 * that holds no contract at that block is `invalid_argument`.
 */
export async function readToken(args: TokenArgs, ctx: ToolContext, deps: RpcDeps): Promise<TokenResult> {
  const chain = evmChain(required(args.chain, "chain", "token"))
  const options = { ...deps, signal: ctx.signal }
  const { address, ens } = await resolveSubject(required(args.token, "token", "token"), chain, options)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  if (!(await atBlock(client, pinned, () => hasCode(client, address, pinned.tag)))) {
    throw new ToolError("invalid_argument", `${address} holds no contract on ${chain.name} at block ${pinned.number}.`)
  }
  const calls = [NAME_CALL, SYMBOL_CALL, DECIMALS_CALL, TOTAL_SUPPLY_CALL].map((data) => ({ to: address, data }))
  const [standards, [name, symbol, decimalsResult, supplyResult], verified, price] = await Promise.all([
    readStandards(client, chain, address, pinned),
    readMany(client, chain, calls, pinned.tag),
    lookupVerified(chain, address, options),
    contractPrice(chain, address, options),
  ])
  const decimals = decimalsOf(decimalsResult)
  const supply = wordOf(supplyResult)
  return {
    chain: chain.key,
    token: address,
    ens,
    block: { number: String(pinned.number), hash: pinned.hash },
    standards,
    name: textOf(name),
    symbol: textOf(symbol),
    decimals,
    total_supply:
      supply === undefined
        ? null
        : { raw: String(supply), formatted: decimals === null ? null : formatAmount(supply, decimals) },
    verified: lookupSummary(verified),
    price,
    explorer: `${chain.explorer}/address/${address}`,
  }
}

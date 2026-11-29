import type { z } from "zod"
import { ensChainOf, evmChain } from "../chains/evm"
import { ToolError } from "../errors"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { lookupVerified } from "./abi.sources"
import { parseEvmAddress } from "./address"
import { atBlock, resolveBlock, type BlockArg } from "./block"
import { isEnsName, resolveEnsName } from "./ens"
import { primaryName } from "./ens.reverse"
import { detectProxy } from "./proxy"
import { readStandards } from "./read.address.standards"
import type { addressSchema } from "./read.address.schema"
import { lookupSummary } from "./read.decode"
import { nativeText } from "./read.format"
import { LATEST_BLOCK, nativeBalance, transactionCount } from "./reads"

/** What `address` takes: the chain's key, an address or an ENS name, and the block the state is read at. */
export type AddressArgs = { chain?: string; address?: string; block?: BlockArg }

type AddressResult = z.output<typeof addressSchema>

/**
 * What an address is at one block: its native balance and nonce, whether it is an account, an EIP-7702 delegated
 * account or a contract (and the proxy pattern a contract follows), a contract's token standards and verification,
 * and its ENS primary name. `address` is an address or an ENS name, which is resolved forward (on-chain only) and
 * shown. `block` (default `latest`) is resolved once and every state value is read at that block, which the result
 * names; a past block on a node that keeps no history fails as `no_history`. The primary name is the exception: it
 * is read on the ENS chain at its latest block, which `ens.chain` says, and a name that could not be read is
 * `not_read`, never "no name".
 */
export async function readAddress(args: AddressArgs, ctx: ToolContext, deps: RpcDeps): Promise<AddressResult> {
  if (args.chain === undefined || args.address === undefined) {
    throw new ToolError("invalid_argument", 'Method "address" needs `chain` and `address`.')
  }
  const chain = evmChain(args.chain)
  const options = { ...deps, signal: ctx.signal }
  const given = isEnsName(args.address) ? await resolveEnsName(args.address, chain, options) : undefined
  const address = given?.address ?? parseEvmAddress(args.address)
  const client = evmClient(chain, options)
  const pinned = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  const [balance, nonce, held, primary] = await Promise.all([
    atBlock(client, pinned, () => nativeBalance(client, address, pinned.tag)),
    atBlock(client, pinned, () => transactionCount(client, address, pinned.tag)),
    detectProxy(client, chain, address, pinned),
    primaryName(address, chain, options),
  ])
  const [standards, verified] =
    held.kind === "contract"
      ? await Promise.all([readStandards(client, chain, address, pinned), lookupVerified(chain, address, options)])
      : [null, null]
  return {
    chain: chain.key,
    address,
    ens: { chain: ensChainOf(chain).key, resolved_from: given?.name ?? null, primary },
    block: { number: String(pinned.number), hash: pinned.hash },
    balance: nativeText(chain, balance),
    nonce: String(nonce),
    ...held,
    standards,
    verified: verified ? lookupSummary(verified) : null,
    explorer: `${chain.explorer}/address/${address}`,
  }
}

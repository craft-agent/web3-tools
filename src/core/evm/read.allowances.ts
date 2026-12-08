import type { z } from "zod"
import { formatAmount } from "../amount"
import { evmChain } from "../chains/evm"
import { isoSeconds } from "../prices/format"
import { evmClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { lookupVerified } from "./abi.sources"
import { firstUnasked, unaskedWords } from "./abi.sources.words"
import { atBlock, resolveBlock, type BlockArg } from "./block"
import { findPairs } from "./read.allowances.pairs"
import type { allowancesSchema } from "./read.allowances.schema"
import { readApprovalState, type ActiveApproval } from "./read.allowances.state"
import { boundedCount, required, resolveSubject } from "./read.subject"
import { readTokenLabels, type TokenLabel } from "./read.token.facts"
import { hasCode, LATEST_BLOCK } from "./reads"

/** What `allowances` takes: the chain, the owner (an address or an ENS name), the block, and how many blocks of logs to scan. */
export type AllowancesArgs = { chain?: string; owner?: string; block?: BlockArg; blocks?: number }

type AllowancesResult = z.output<typeof allowancesSchema>

const DEFAULT_BLOCKS = 100_000
const MAX_BLOCKS = 2_000_000

/** The most tokens whose symbol and decimals are read. */
const MAX_LABELLED = 30

/** The most spenders whose verified name is looked up. */
const MAX_NAMED = 8

/** The last second of the year 9999, which ISO 8601 writes in four digits. */
const LAST_ISO_SECOND = 253_402_300_799n

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function ofKind<K extends ActiveApproval["kind"]>(active: readonly ActiveApproval[], kind: K) {
  return active.filter((approval): approval is Extract<ActiveApproval, { kind: K }> => approval.kind === kind)
}

/**
 * What an owner has approved, as it stands at one block: ERC-20 allowances, operators over whole NFT collections, and
 * Permit2 allowances (with their expiry), each found from the owner's approval logs over the last `blocks` blocks
 * (default 100 000, at most 2 000 000; at most 24 requests for each kind of log, and the coverage says what was read)
 * and then read as they stand now: pairs now at 0, false or expired are dropped and counted. Single-token ERC-721
 * approvals are not read, and Permit2 is read only where it holds code at the block. Spenders' verified names come
 * from the verified sources for the first 8, and the symbols and decimals of the first 30 tokens are read.
 */
export async function readAllowances(args: AllowancesArgs, ctx: ToolContext, deps: RpcDeps): Promise<AllowancesResult> {
  const chain = evmChain(required(args.chain, "chain", "allowances"))
  const blocks = boundedCount(args.blocks, DEFAULT_BLOCKS, MAX_BLOCKS, "blocks", "allowances")
  const options = { ...deps, signal: ctx.signal }
  const { address: owner, ens } = await resolveSubject(required(args.owner, "owner", "allowances"), chain, options)
  const client = evmClient(chain, options)
  const block = await resolveBlock(client, args.block ?? LATEST_BLOCK)
  const permit2 = chain.permit2
  const deployed = permit2 !== undefined && (await atBlock(client, block, () => hasCode(client, permit2, block.tag)))
  const found = await findPairs(client, chain, owner, block, blocks, deployed ? permit2 : undefined)
  const { active, cleared, unreadable } = await readApprovalState(client, chain, owner, found.pairs, block)
  const allTokens = distinct(active.map((approval) => approval.token))
  const tokens = allTokens.slice(0, MAX_LABELLED)
  const spenders = distinct(active.map((approval) => approval.spender))
  const named = spenders.slice(0, MAX_NAMED)
  const [labels, lookups] = await Promise.all([
    readTokenLabels(client, chain, tokens, block.tag),
    Promise.all(named.map((spender) => lookupVerified(chain, spender, options))),
  ])
  const labelOf = new Map<string, TokenLabel>(tokens.map((token, index) => [token, labels[index] as TokenLabel]))
  const nameOf = new Map(
    named.map((spender, index) => [spender, lookups[index]?.status === "verified" ? lookups[index].name : null]),
  )
  const token = (address: string) => ({ address, symbol: null, decimals: null, ...labelOf.get(address) })
  const spender = (address: string) => ({ address, verified_name: nameOf.get(address) ?? null })
  const amount = (raw: bigint, address: string) => {
    const decimals = labelOf.get(address)?.decimals ?? null
    return { raw: String(raw), formatted: decimals === null ? null : formatAmount(raw, decimals) }
  }
  const failedNames = lookups.filter((lookup) => lookup.status === "not_read").length
  const unasked = firstUnasked(lookups)
  const unaskedNames = lookups.filter((lookup) => firstUnasked([lookup]) !== undefined).length
  return {
    chain: chain.key,
    owner,
    ens,
    block: { number: String(block.number), hash: block.hash },
    coverage: found.coverage,
    token_approvals: ofKind(active, "allowance").map((approval) => ({
      token: token(approval.token),
      spender: spender(approval.spender),
      amount: amount(approval.amount, approval.token),
      unlimited: approval.unlimited,
    })),
    operators: ofKind(active, "operator").map((approval) => ({
      collection: { address: approval.token, symbol: labelOf.get(approval.token)?.symbol ?? null },
      operator: spender(approval.spender),
    })),
    permit2: ofKind(active, "permit2").map((approval) => ({
      token: token(approval.token),
      spender: spender(approval.spender),
      amount: amount(approval.amount, approval.token),
      unlimited: approval.unlimited,
      expiration: String(approval.expiration),
      expires_at: approval.expiration > LAST_ISO_SECOND ? null : isoSeconds(Number(approval.expiration)),
      nonce: String(approval.nonce),
    })),
    omitted: found.omitted,
    cleared,
    not_read: [
      "nft_single_approvals",
      ...found.notRead,
      ...(permit2 === undefined || deployed ? [] : [`permit2: not deployed on ${chain.name} at block ${block.number}`]),
      ...(unreadable > 0 ? [`${unreadable} approvals whose contract did not answer`] : []),
      ...(allTokens.length > MAX_LABELLED ? [`symbols and decimals of ${allTokens.length - MAX_LABELLED} tokens`] : []),
      ...(spenders.length > MAX_NAMED ? [`verified names of ${spenders.length - MAX_NAMED} spenders`] : []),
      ...(failedNames > 0 ? [`verified names of ${failedNames} spenders: the lookup failed`] : []),
      ...(unasked === undefined
        ? []
        : [`verified names of ${unaskedNames} spenders: not verified${unaskedWords(unasked)}`]),
    ],
  }
}

import { formatAmount } from "../amount"
import { solanaChain } from "../chains/solana"
import { ToolError } from "../errors"
import { TESTNET_PRICE, type Price } from "../prices/schema"
import { solanaTokenPrices } from "../prices/solana"
import { solanaClient, type JsonRpcClient, type RpcDeps } from "../rpc/client"
import type { ToolContext } from "../tool"
import { parseSolanaAddress } from "./address"
import { readMint, type MintView } from "./read.mint"
import { readControllers } from "./read.risk.controllers"
import { readEpoch } from "./read.risk.epoch"
import { extensionPowers, hookProgramOf } from "./read.risk.extensions"
import { TRANSFER_FEE_CONFIG } from "./read.risk.fee"
import { authorityPowers, holdersPower, metaplexPowers, singleKeyFindings, sortFindings } from "./read.risk.findings"
import { readHolders } from "./read.risk.holders"
import { readHookProgram } from "./read.risk.hook"
import type { RiskResult } from "./read.risk.schema"
import { tokenProgramOf } from "./read.token"
import { addressUrl } from "./send.lookup"
import { SlotRead, slotSummary } from "./slot"

/** What `risk` takes: the cluster's key and the mint, both optional until the method needs them. */
export type RiskArgs = { chain?: string; token?: string }

/** What no read of a mint's state can tell, whatever the token. */
const ALWAYS_UNKNOWN = [
  "whether it can be sold and what a trade costs (no trade is simulated)",
  "liquidity",
  "who owns the largest accounts: pools, exchanges and locks hold for many owners",
]

type State = Pick<RiskResult, "findings" | "controllers" | "controllers_omitted" | "holders" | "unknowns">

/** The unknowns for the metadata a mint has and that could not be read. */
function metadataUnknowns(view: MintView): string[] {
  const { metaplex, token2022 } = view
  return [
    ...(metaplex.reason === null ? [] : [`the Token Metadata account was not read: ${metaplex.reason}`]),
    ...(token2022.reason === null ? [] : [`the Token-2022 metadata was not read: ${token2022.reason}`]),
  ]
}

/** Everything the mint's state and its follow-up reads say, at the read's slot. */
async function readState(client: JsonRpcClient, read: SlotRead, view: MintView): Promise<State> {
  const { facts, mint } = view
  const hookProgram = hookProgramOf(facts.extensions)
  const hasFee = facts.extensions.some(({ name }) => name === TRANSFER_FEE_CONFIG)
  const [hook, epoch] = await Promise.all([
    hookProgram === null ? null : readHookProgram(client, read, hookProgram),
    hasFee ? readEpoch(client) : null,
  ])
  const extensions = extensionPowers(facts.extensions, { hook, epoch })
  const authorities = authorityPowers(view)
  const metadata = metaplexPowers(view)
  const supply = { raw: facts.supply, decimals: facts.decimals, readAt: String(read.minContextSlot()) }
  const [controllers, holders] = await Promise.all([
    readControllers(client, read, [...authorities.holders, ...extensions.holders, ...metadata.holders]),
    readHolders(client, read, mint, supply),
  ])
  const concentration = holders.holders === null ? undefined : holdersPower(holders.holders)
  const powers = [
    ...authorities.powers,
    ...extensions.powers,
    ...metadata.powers,
    ...(concentration ? [concentration] : []),
  ]
  return {
    findings: sortFindings([
      ...powers.map(({ finding }) => finding),
      ...singleKeyFindings(controllers.controllers, powers),
    ]),
    controllers: controllers.controllers,
    controllers_omitted: controllers.omitted,
    holders: holders.holders,
    unknowns: [
      ...ALWAYS_UNKNOWN,
      ...metadataUnknowns(view),
      ...(hook?.unknowns ?? []),
      ...(epoch !== null && "failure" in epoch
        ? [`which transfer fee is in force: the current epoch was not read (${epoch.failure})`]
        : []),
      ...extensions.unknowns,
      ...(extensions.cuts.length === 0 ? [] : ["text in an extension's state was cut to 200 characters"]),
      ...controllers.unknowns,
      ...holders.unknowns,
    ],
  }
}

/**
 * What a token mint's own state lets someone do to its holders, at one slot, as findings with their evidence and
 * confidence: never a score. The mint and its Token Metadata account are read together; then the accounts of each
 * authority it names (a key, a program derived address, a multisig with its threshold, a program or another program's
 * account), the program a transfer hook runs and the mint's largest token accounts with their owners follow at that
 * slot. Findings are read from the mint's state (confidence high); holder concentration is a lead (confidence medium,
 * and never above medium, since a pool or an exchange holds for many owners). What was not read is in `unknowns`; a read
 * that fails inside becomes one, and only a bad argument, an address that is no token mint, or the read of the mint
 * itself fails the call.
 */
export async function readRisk(args: RiskArgs, ctx: ToolContext, deps: RpcDeps): Promise<RiskResult> {
  if (args.chain === undefined || args.token === undefined) {
    throw new ToolError("invalid_argument", 'Method "risk" needs `chain` and `token`.')
  }
  const chain = solanaChain(args.chain)
  const mint = parseSolanaAddress(args.token, "token")
  const clientDeps = { ...deps, signal: ctx.signal }
  const client = solanaClient(chain, clientDeps)
  const read = new SlotRead({ signal: ctx.signal })
  const view = await readMint(client, read, mint)
  const [state, [price]] = await Promise.all([
    readState(client, read, view),
    chain.testnet ? [TESTNET_PRICE] : solanaTokenPrices([mint], clientDeps),
  ])
  const { facts, label } = view
  return {
    chain: chain.key,
    token: mint,
    slot: slotSummary(read),
    program: tokenProgramOf(facts.program),
    name: label.name,
    symbol: label.symbol,
    decimals: facts.decimals,
    supply: { raw: String(facts.supply), formatted: formatAmount(facts.supply, facts.decimals) },
    ...state,
    price: price as Price,
    explorer: addressUrl(chain, mint),
  }
}

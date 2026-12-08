import { formatAmount } from "../amount"
import type { EvmChain } from "../chains/evm"
import type { RpcDeps, JsonRpcClient } from "../rpc/client"
import type { ToolContext } from "../tool"
import { decodeResult } from "./abi.codec"
import { itemSelector, parseSignature } from "./abi.signature"
import { firstUnasked } from "./abi.sources.words"
import type { BlockArg, PinnedBlock } from "./block"
import { classifyPowers } from "./contract.powers"
import type { ProxyInfo } from "./proxy"
import { readContractParts } from "./read.contract.parts"
import { resolvedAbiSummary } from "./read.decode"
import { readMany } from "./multicall"
import { attempt } from "./read.risk.attempt"
import { BEACON_OWNER_ROLE, PROXY_ADMIN_ROLE, readControllers, type Holder } from "./read.risk.controllers"
import { readFacts, type RiskFacts } from "./read.risk.facts"
import {
  codeFinding,
  notATokenFindings,
  pausedFindings,
  powerFindings,
  proxyFindings,
  renouncedFindings,
  singleKeyFindings,
  sortFindings,
} from "./read.risk.findings"
import type { RiskResult } from "./read.risk.schema"
import { riskRank, roleHolders } from "./read.risk.state"
import { unknownsOf } from "./read.risk.unknowns"
import { contractPrice } from "./read.price"

/** What `risk` takes: the chain, the token contract (an address or an ENS name) and the block it is read at. */
export type RiskArgs = { chain?: string; token?: string; block?: BlockArg }

const BEACON_OWNER = parseSignature("owner() returns (address)")

/** The function names whose presence means roles are granted by AccessControl. */
const ACCESS_CONTROL_FUNCTIONS = ["hasRole", "grantRole"]

function amountOf(raw: bigint | null, decimals: number | null): RiskResult["supply"]["cap"] {
  return raw === null ? null : { raw: String(raw), formatted: decimals === null ? null : formatAmount(raw, decimals) }
}

/** The owner a beacon proxy's beacon answers at `block`, as a role holder; `null` for another proxy or no answer. */
async function readBeaconOwner(
  client: JsonRpcClient,
  chain: EvmChain,
  proxy: ProxyInfo | null,
  block: PinnedBlock,
): Promise<Holder | null> {
  if (proxy?.type !== "eip1967_beacon" || proxy.beacon === undefined) return null
  const to = proxy.beacon
  const read = await attempt(() => readMany(client, chain, [{ to, data: itemSelector(BEACON_OWNER) }], block.tag))
  const [answer] = read.ok ? read.value : []
  const owner = answer?.ok ? decodeResult(BEACON_OWNER, answer.data)?.[0]?.value : undefined
  return typeof owner === "string" ? { role: BEACON_OWNER_ROLE, address: owner } : null
}

function supplyOf(facts: RiskFacts): RiskResult["supply"] {
  return {
    total_supply: amountOf(facts.total_supply, facts.decimals),
    cap: amountOf(facts.cap, facts.decimals),
    max_supply: amountOf(facts.max_supply, facts.decimals),
  }
}

/**
 * What a token's code and controllers can do to its holders, at one block, as findings with their evidence and
 * confidence: never a score. It shares `contract`'s reading (the proxy, the verified ABI or the guessed selectors,
 * the state getters, the powers the names suggest) and adds who holds each role (a key, a multisig with its threshold,
 * a timelock with its delay, a contract or nobody), the proxy's admin or beacon owner, the paused flag, the token's
 * facts and its price. A function's name is a lead, not proof; unverified code is a high finding and its powers are
 * low confidence. What was not read is in `unknowns`; a read that fails inside becomes one, and only a bad argument,
 * an account, or a chain read the whole result needs (the block, the code) fails the call.
 */
export async function readRisk(args: RiskArgs, ctx: ToolContext, deps: RpcDeps): Promise<RiskResult> {
  const parts = await readContractParts(
    { method: "risk", field: "token", chain: args.chain, subject: args.token, block: args.block },
    ctx,
    deps,
    riskRank,
  )
  const { chain, options, client, address, ens, pinned, resolved, verified, listing, reading, guess } = parts
  const proxy = resolved.proxy.proxy
  const [read, beaconOwner, price] = await Promise.all([
    readFacts(client, chain, address, pinned, reading.state),
    readBeaconOwner(client, chain, proxy, pinned),
    contractPrice(chain, address, options),
  ])
  const holders: Holder[] = [
    ...(proxy?.admin ? [{ role: PROXY_ADMIN_ROLE, address: proxy.admin }] : []),
    ...(beaconOwner === null ? [] : [beaconOwner]),
    ...roleHolders(reading.state),
  ]
  const held = await readControllers(client, chain, holders, pinned)
  const powers = guess
    ? classifyPowers(guess.candidates, "guessed_selectors")
    : classifyPowers(listing.writes, "verified_abi")
  const names = guess
    ? guess.candidates.map(({ name }) => name)
    : resolved.abi.flatMap(({ item }) => (item.type === "function" ? [item.name] : []))
  const unverified = [resolved.contract, resolved.implementation].every(
    (lookup) => lookup === null || lookup.status === "unverified",
  )
  const power = powerFindings(powers, proxy, reading.state)
  const fromProxy = proxyFindings(proxy, held.controllers)
  const findings = sortFindings([
    ...(unverified ? [codeFinding(firstUnasked([resolved.implementation, resolved.contract]))] : []),
    ...fromProxy,
    ...power,
    ...renouncedFindings(reading.state, proxy, held.controllers),
    ...singleKeyFindings(held.controllers, [...fromProxy, ...power]),
    ...pausedFindings(reading.state),
    ...notATokenFindings(read.facts, read.complete),
  ])
  return {
    chain: chain.key,
    token: address,
    ens,
    block: { number: String(pinned.number), hash: pinned.hash },
    name: read.facts.name,
    symbol: read.facts.symbol,
    decimals: read.facts.decimals,
    supply: supplyOf(read.facts),
    verified: resolvedAbiSummary(resolved),
    proxy,
    findings,
    controllers: held.controllers,
    controllers_omitted: held.omitted,
    unknowns: unknownsOf({
      contract: resolved.contract,
      implementation: resolved.implementation,
      implementationAddress: resolved.implementation_address,
      verified,
      reading,
      guess,
      proxy,
      beaconOwnerRead: beaconOwner !== null,
      held,
      facts: read.unknowns,
      accessControl: ACCESS_CONTROL_FUNCTIONS.some((name) => names.includes(name)),
      highAreas: [...new Set(power.filter(({ severity }) => severity === "high").map(({ area }) => area))],
    }),
    price,
    explorer: `${chain.explorer}/address/${address}`,
  }
}

import { z } from "zod"
import { formatAmount } from "../amount"
import type { SolanaChain } from "../chains/solana"
import { NOT_DEACTIVATED } from "./lookup"
import { solText } from "./read.format"
import type { SolanaAccount } from "./reads"

/** The facts a kind of address gives (`null` for a kind that has none, or whose parsed data was not what it should be) and what was not read. */
export type AddressFacts = { facts: Record<string, unknown> | null; notRead: string[] }

/** The kinds of address that have facts, by the program that owns the account or the kind of token account it is. */
export const FACT_KINDS = ["token_account", "mint", "nonce", "stake", "lookup_table"] as const

/** The kinds of address that have facts. */
export type FactKind = (typeof FACT_KINDS)[number]

/** `u64::MAX` as the node's `jsonParsed` writes it: the deactivation slot of a lookup table that is not deactivated. */
const NOT_DEACTIVATED_SLOT = String(NOT_DEACTIVATED)

const digits = z.string().regex(/^\d{1,20}$/)
const optionalAddress = z.string().nullish()
const extensionsSchema = z.array(z.object({ extension: z.string() })).nullish()

const tokenAmountSchema = z.object({ amount: digits, decimals: z.number().int().min(0) })

const tokenAccountSchema = z.object({
  mint: z.string(),
  owner: z.string(),
  state: z.string(),
  tokenAmount: tokenAmountSchema,
  delegate: optionalAddress,
  delegatedAmount: tokenAmountSchema.nullish(),
  closeAuthority: optionalAddress,
  extensions: extensionsSchema,
})

const mintSchema = z.object({
  decimals: z.number().int().min(0),
  supply: digits,
  mintAuthority: optionalAddress,
  freezeAuthority: optionalAddress,
  extensions: extensionsSchema,
})

const nonceSchema = z.object({
  authority: z.string(),
  blockhash: z.string(),
  feeCalculator: z.object({ lamportsPerSignature: digits }),
})

const stakeSchema = z.object({
  meta: z.object({ authorized: z.object({ staker: z.string(), withdrawer: z.string() }) }),
  stake: z
    .object({
      delegation: z.object({ voter: z.string(), stake: digits, activationEpoch: digits.nullish() }),
    })
    .nullish(),
})

const lookupTableSchema = z.object({
  addresses: z.array(z.string()),
  authority: optionalAddress,
  deactivationSlot: digits,
})

const NOT_PARSED = "The node did not parse this account's data, so its facts were not read."
const UNEXPECTED_SHAPE =
  "The node's parsed data of this account is not in the shape this read knows, so its facts were not read."

function names(extensions: { extension: string }[] | null | undefined): string[] {
  return (extensions ?? []).map(({ extension }) => extension)
}

function tokenAccountFacts(info: z.output<typeof tokenAccountSchema>): Record<string, unknown> {
  const { tokenAmount, delegatedAmount } = info
  return {
    mint: info.mint,
    owner: info.owner,
    amount: formatAmount(BigInt(tokenAmount.amount), tokenAmount.decimals),
    raw_amount: tokenAmount.amount,
    decimals: tokenAmount.decimals,
    delegate: info.delegate ?? null,
    delegated_amount: delegatedAmount ? formatAmount(BigInt(delegatedAmount.amount), delegatedAmount.decimals) : null,
    state: info.state,
    close_authority: info.closeAuthority ?? null,
    extensions: names(info.extensions),
  }
}

function mintFacts(info: z.output<typeof mintSchema>): Record<string, unknown> {
  return {
    decimals: info.decimals,
    supply: formatAmount(BigInt(info.supply), info.decimals),
    raw_supply: info.supply,
    mint_authority: info.mintAuthority ?? null,
    freeze_authority: info.freezeAuthority ?? null,
    extensions: names(info.extensions),
  }
}

function nonceFacts(chain: SolanaChain, info: z.output<typeof nonceSchema>): Record<string, unknown> {
  const fee = BigInt(info.feeCalculator.lamportsPerSignature)
  return {
    authority: info.authority,
    blockhash: info.blockhash,
    fee_per_signature_lamports: info.feeCalculator.lamportsPerSignature,
    fee_per_signature: solText(chain, fee),
  }
}

function stakeFacts(chain: SolanaChain, state: string, info: z.output<typeof stakeSchema>): Record<string, unknown> {
  const delegation = info.stake?.delegation
  return {
    state,
    staker: info.meta.authorized.staker,
    withdrawer: info.meta.authorized.withdrawer,
    vote_account: delegation?.voter ?? null,
    stake: delegation ? solText(chain, BigInt(delegation.stake)) : null,
    stake_lamports: delegation?.stake ?? null,
    activation_epoch: delegation?.activationEpoch ?? null,
  }
}

function lookupTableFacts(info: z.output<typeof lookupTableSchema>): Record<string, unknown> {
  return {
    authority: info.authority ?? null,
    addresses: info.addresses.length,
    deactivation_slot: info.deactivationSlot === NOT_DEACTIVATED_SLOT ? null : info.deactivationSlot,
  }
}

/** The facts of `kind` from what the node parsed of `account`'s data: those of a token account, a mint, a nonce, a stake or a lookup table. */
export function addressFacts(chain: SolanaChain, kind: FactKind, account: SolanaAccount): AddressFacts {
  const { parsed } = account
  if (parsed === undefined) return { facts: null, notRead: [NOT_PARSED] }
  const unexpected = { facts: null, notRead: [UNEXPECTED_SHAPE] }
  switch (kind) {
    case "token_account": {
      const info = tokenAccountSchema.safeParse(parsed.info)
      return info.success ? { facts: tokenAccountFacts(info.data), notRead: [] } : unexpected
    }
    case "mint": {
      const info = mintSchema.safeParse(parsed.info)
      return info.success ? { facts: mintFacts(info.data), notRead: [] } : unexpected
    }
    case "nonce": {
      const info = nonceSchema.safeParse(parsed.info)
      return info.success && parsed.type === "initialized"
        ? { facts: nonceFacts(chain, info.data), notRead: [] }
        : unexpected
    }
    case "stake": {
      const info = stakeSchema.safeParse(parsed.info)
      return info.success ? { facts: stakeFacts(chain, parsed.type, info.data), notRead: [] } : unexpected
    }
    case "lookup_table": {
      const info = lookupTableSchema.safeParse(parsed.info)
      return info.success ? { facts: lookupTableFacts(info.data), notRead: [] } : unexpected
    }
  }
}

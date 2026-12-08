import type { z } from "zod"
import { formatAmount } from "../amount"
import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex, readWord, WORD_BYTES } from "./abi"
import type { PinnedBlock } from "./block"
import { readMany, type CallResult } from "./multicall"
import { signedNativeText } from "./read.format"
import { isNoHistory } from "./read.transaction.abi"
import { MAX_HOLDERS, MAX_NFT_TRANSFERS, MAX_TOKEN_FACTS, MAX_TOKENS } from "./read.transaction.limits"
import { transferEvents, type TransferEvent } from "./read.transaction.logs"
import type { NodeReceipt, NodeTransaction } from "./read.transaction.node"
import type { transactionSchema } from "./read.transaction.schema"
import { decodeSymbol, MAX_TOKEN_DECIMALS } from "./reads"
import { DECIMALS_CALL, SYMBOL_CALL } from "./views"

type Schema = z.output<typeof transactionSchema>
type BalanceChanges = NonNullable<Schema["balance_changes"]>
type TokenChange = BalanceChanges["tokens"][number]
type NftTransfers = NonNullable<Schema["nft_transfers"]>

/** What the logs and the value say changed hands. */
export type ChangeReading = {
  balanceChanges: BalanceChanges
  nftTransfers: NftTransfers
  nftTransfersOmitted: number
  /** Set when the node kept no state for the block the tokens' symbols and decimals are read at. */
  factsUnread: boolean
}

/** A token's net change per holder, in the order the holders first appear. */
type Totals = { token: string; basis: TokenChange["basis"]; holders: Map<string, bigint> }

type TokenFacts = { decimals: number; symbol: string | null }

function add(holders: Map<string, bigint>, holder: string, change: bigint): void {
  holders.set(holder, (holders.get(holder) ?? 0n) + change)
}

/** The tokens the logs move, in the order they first appear: those with a `Transfer` first, then WETH-style ones that emit none. */
function tokenTotals(events: readonly TransferEvent[]): Totals[] {
  const transfers = new Map<string, Totals>()
  const wrapped = new Map<string, Totals>()
  const entry = (map: Map<string, Totals>, token: string, basis: Totals["basis"]) => {
    const held = map.get(token) ?? { token, basis, holders: new Map<string, bigint>() }
    map.set(token, held)
    return held.holders
  }
  for (const event of events) {
    if (event.kind === "erc20") {
      const holders = entry(transfers, event.token, "transfer")
      add(holders, event.from, -event.amount)
      add(holders, event.to, event.amount)
    } else if (event.kind === "deposit" || event.kind === "withdrawal") {
      add(
        entry(wrapped, event.token, "deposit_withdrawal"),
        event.holder,
        event.kind === "deposit" ? event.amount : -event.amount,
      )
    }
  }
  return [...transfers.values(), ...[...wrapped.values()].filter(({ token }) => !transfers.has(token))]
}

function factsOf(decimals: CallResult | undefined, symbol: CallResult | undefined): TokenFacts | undefined {
  const bytes = decimals?.ok ? bytesOfHex(decimals.data) : undefined
  const word = bytes && bytes.length >= WORD_BYTES ? readWord(bytes, 0) : undefined
  if (word === undefined || word > MAX_TOKEN_DECIMALS) return undefined
  const symbolBytes = symbol?.ok ? bytesOfHex(symbol.data) : undefined
  return { decimals: Number(word), symbol: symbolBytes ? decodeSymbol(symbolBytes) : null }
}

/** The symbol and decimals of each of `tokens` at `block`, in one batch; `undefined` for a token that does not answer `decimals()`. */
async function readFacts(
  client: JsonRpcClient,
  chain: EvmChain,
  tokens: readonly string[],
  block: PinnedBlock,
): Promise<(TokenFacts | undefined)[]> {
  const calls = tokens.flatMap((to) => [DECIMALS_CALL, SYMBOL_CALL].map((data) => ({ to, data })))
  const results = await readMany(client, chain, calls, block.tag)
  return tokens.map((_, index) => factsOf(results[2 * index], results[2 * index + 1]))
}

function signed(units: bigint, decimals: number | null): string {
  const digits =
    decimals === null ? (units < 0n ? -units : units).toString() : formatAmount(units < 0n ? -units : units, decimals)
  return `${units < 0n ? "-" : "+"}${digits}`
}

function tokenChange({ token, basis, holders }: Totals, facts: TokenFacts | undefined): TokenChange {
  const changed = [...holders].filter(([, change]) => change !== 0n)
  return {
    token,
    symbol: facts?.symbol ?? null,
    decimals: facts?.decimals ?? null,
    basis,
    holders: changed
      .slice(0, MAX_HOLDERS)
      .map(([address, change]) => ({ address, change: signed(change, facts?.decimals ?? null) })),
    holders_omitted: Math.max(0, changed.length - MAX_HOLDERS),
  }
}

/** The native coin: the sender pays the fee and, when the transaction succeeded, its value, which the recipient (or the new contract) gets. */
function nativeChanges(chain: EvmChain, tx: NodeTransaction, receipt: NodeReceipt, fee: bigint) {
  const changes = new Map<string, bigint>()
  const moved = receipt.status === 1 ? tx.value : 0n
  add(changes, tx.from, -(moved + fee))
  const recipient = tx.to ?? receipt.contractAddress
  if (recipient !== null) add(changes, recipient, moved)
  return [...changes]
    .filter(([, change]) => change !== 0n)
    .map(([address, change]) => ({ address, change: signedNativeText(chain, change) }))
}

function nftTransfersOf(events: readonly TransferEvent[]): NftTransfers {
  return events.flatMap((event): NftTransfers => {
    if (event.kind === "erc721") {
      const { token, from, to } = event
      return [{ standard: "erc721", token, token_id: String(event.tokenId), amount: "1", from, to, operator: null }]
    }
    if (event.kind !== "erc1155") return []
    const { token, from, to, operator } = event
    return [
      { standard: "erc1155", token, token_id: String(event.tokenId), amount: String(event.amount), from, to, operator },
    ]
  })
}

/**
 * What a confirmed or failed transaction moved: the native coin from the sender's value and fee, the ERC-20 tokens
 * from its `Transfer` logs (and WETH-style `Deposit` and `Withdrawal` logs of a token that emits no `Transfer`; a
 * chain's own log of a native transfer is not one), per holder, and the NFTs from ERC-721 `Transfer` and ERC-1155
 * `TransferSingle` and `TransferBatch` logs. The symbol and decimals of the first 15 tokens are read at the
 * transaction's block in one batch; the rest, and a token that does not answer, are in their smallest unit. `fee` is what the sender paid (0 when the receipt gives no price). Internal
 * transfers are not read: no trace is run.
 */
export async function readChanges(
  client: JsonRpcClient,
  chain: EvmChain,
  tx: NodeTransaction,
  receipt: NodeReceipt,
  fee: bigint,
  block: PinnedBlock,
): Promise<ChangeReading> {
  const events = transferEvents(receipt.logs)
  const totals = tokenTotals(events)
  const window = totals.slice(0, MAX_TOKEN_FACTS)
  let facts: (TokenFacts | undefined)[] = []
  let factsUnread = false
  if (window.length > 0) {
    try {
      facts = await readFacts(
        client,
        chain,
        window.map(({ token }) => token),
        block,
      )
    } catch (error) {
      if (!isNoHistory(error)) throw error
      factsUnread = true
    }
  }
  const tokens = totals.flatMap((held, index) => {
    const inWindow = index < MAX_TOKEN_FACTS
    const read = facts[index]
    if (held.basis === "deposit_withdrawal" && (!inWindow || !read)) return []
    return [tokenChange(held, read)]
  })
  const nft = nftTransfersOf(events)
  return {
    balanceChanges: {
      native: nativeChanges(chain, tx, receipt, fee),
      tokens: tokens.slice(0, MAX_TOKENS),
      tokens_omitted: Math.max(0, tokens.length - MAX_TOKENS),
      facts_omitted: Math.max(0, totals.filter(({ basis }) => basis === "transfer").length - MAX_TOKEN_FACTS),
    },
    nftTransfers: nft.slice(0, MAX_NFT_TRANSFERS),
    nftTransfersOmitted: Math.max(0, nft.length - MAX_NFT_TRANSFERS),
    factsUnread,
  }
}

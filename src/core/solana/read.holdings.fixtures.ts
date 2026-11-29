import { combineFetch } from "../http/testing"
import { COINGECKO_HOST, FakeCoinGecko, FakeJupiter, JUPITER_HOST } from "../prices/testing"
import { COINGECKO_KEY_VARIABLE, HELIUS_KEY_VARIABLE } from "../rpc/providers"
import { invoke } from "../tool"
import { defineSolanaRead } from "./read"
import { CTX } from "./read.decode.fixtures"
import { testAddress } from "./testing"
import { FakeSolanaCluster } from "./testing.cluster"

/** The wallet the holdings tests are about, and tokens it holds. */
export const OWNER = testAddress(1)
export const STABLE = testAddress(10)
export const MEME = testAddress(11)
export const SPAM = testAddress(12)
export const EMPTIED = testAddress(13)
export const NFT = testAddress(14)
export const DELEGATE = testAddress(20)

/** The environment in which CoinGecko is asked with a key, so that it prices many tokens at once. */
export const KEYED = { [COINGECKO_KEY_VARIABLE]: "cg-demo-0123456789" }

/** The same, and Helius is the provider. */
export const WITH_HELIUS = { ...KEYED, [HELIUS_KEY_VARIABLE]: "helius-demo-0123456789" }

/** What an `fund` gives the owner: 2 SOL, 1000 STABLE (6 decimals) and 5 MEME (9). */
export const SOL = 1_000_000_000n

/** A fake cluster, CoinGecko and Jupiter behind one `fetch`, and a `read` of `web3_solana_read` through it. */
export function setupHoldings(env: Record<string, string> = KEYED) {
  const cluster = new FakeSolanaCluster()
  const coingecko = new FakeCoinGecko()
  const jupiter = new FakeJupiter()
  const fetch = combineFetch({ [COINGECKO_HOST]: coingecko.fetch, [JUPITER_HOST]: jupiter.fetch }, cluster.fetch)
  const tool = defineSolanaRead({ fetch, env })
  return {
    cluster,
    coingecko,
    jupiter,
    /** Calls the tool with `args` and the chain `solana` unless they name one. */
    call: (args: Record<string, unknown>) => invoke(tool, { chain: "solana", ...args }, CTX),
  }
}

/** Gives `OWNER` 2 SOL, 1000 STABLE and 5 MEME, each in its associated token account and with a Token Metadata account. */
export function fund(cluster: FakeSolanaCluster): void {
  cluster.setBalance(OWNER, 2n * SOL)
  cluster.addMint(STABLE, { decimals: 6, supply: 10n ** 12n })
  cluster.addMetadata({ mint: STABLE, symbol: "USDS", name: "Stable Dollar", tokenStandard: 2 })
  cluster.addAssociatedTokenAccount(OWNER, STABLE, { amount: 1_000_000_000n })
  cluster.addMint(MEME, { decimals: 9, supply: 10n ** 18n })
  cluster.addMetadata({ mint: MEME, symbol: "MEME", name: "Meme Coin", tokenStandard: 2 })
  cluster.addAssociatedTokenAccount(OWNER, MEME, { amount: 5n * SOL })
}

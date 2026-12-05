import { FakeHyperEvm } from "../cctp/testing"
import { FakeCircle } from "../cctp/testing.circle"
import { CCTP_USDC_DECIMALS } from "../cctp/withdrawal-fee"
import { CCTP_MESSENGER_V2, cctpRoute } from "../chains/cctp"
import { HYPERLIQUID_NETWORKS, type HyperliquidNetworkKey } from "../chains/hyperliquid"
import { ETHER, MAX_FEE } from "../evm/send.testing"
import { FakeEvmChain, type FakeErc20 } from "../evm/testing"
import { HARDHAT_ADDRESS_0 } from "../evm/testing.sign"
import { combineFetch } from "../http/testing"
import type { FetchLike } from "../rpc/client"
import { makeToolRig, type ToolRig, type WalletRigOptions } from "../write/testing"
import { defineHyperliquidDeposit } from "./deposit"
import { FakeVenue } from "./testing"

export { cleanRigs, expectRefused } from "../write/testing"

/** The USDC the wallet `main` holds on the source chain of a rig: 100, in USDC's smallest unit. */
export const USDC_HELD = 100_000_000n

/** What a deposit rig joins: the source chain, Circle, HyperEVM and the venue, behind one `fetch`. */
export type DepositFake = {
  readonly fetch: FetchLike
  mine(): unknown
  /** The source chain, where the USDC is burned. */
  readonly chain: FakeEvmChain
  /** The USDC of the source chain, whose balances and allowances a test reads and sets. */
  readonly usdc: FakeErc20
  readonly circle: FakeCircle
  readonly evm: FakeHyperEvm
  readonly venue: FakeVenue
}

/** `web3_hyperliquid_deposit` wired to the fakes: a fresh state directory, a clock and a wait that mines instead of waiting. */
export type DepositRig = ToolRig<ReturnType<typeof defineHyperliquidDeposit>, DepositFake>

/** What a rig is set up with: the network credited and the chain it comes from, and the wallets and settings of the call. */
export type DepositRigOptions = WalletRigOptions & { network?: HyperliquidNetworkKey; chain?: string }

/** The address that holds the USDC and is credited, lower case as the fakes key it. */
export const HOLDER = HARDHAT_ADDRESS_0.toLowerCase()

/** The key of the allowance of `network`'s messenger from the wallet `main`, in a fake token's map. */
export function allowanceKey(network: HyperliquidNetworkKey): string {
  return `${HOLDER}:${CCTP_MESSENGER_V2[network].toLowerCase()}`
}

/**
 * The tool wired to a fake source chain where `main` holds 10 coins and 100 USDC (a token of 6 decimals) and
 * the network's messenger is a contract, a fake Circle that quotes a fast transfer, a fake HyperEVM and a fake venue
 * whose two networks both have an account for `main`. Testnet and Base Sepolia unless `options` say otherwise.
 */
export function makeDepositRig({
  network = "testnet",
  chain = network === "testnet" ? "base-sepolia" : "base",
  ...rest
}: DepositRigOptions = {}): DepositRig {
  const route = cctpRoute(network, chain)
  const node = new FakeEvmChain(route.key).setBalance(HARDHAT_ADDRESS_0, 10n * ETHER)
  const usdc = node.addErc20(route.usdc, {
    decimals: CCTP_USDC_DECIMALS,
    symbol: "USDC",
    balances: { [HARDHAT_ADDRESS_0]: USDC_HELD },
  })
  node.addContract(CCTP_MESSENGER_V2[network])
  const venue = new FakeVenue()
  for (const state of [venue.mainnet, venue.testnet]) state.account(HARDHAT_ADDRESS_0)
  const hosts = HYPERLIQUID_NETWORKS.map((entry) => [new URL(entry.api).host, venue.fetch] as const)
  const evm = new FakeHyperEvm()
  const circle = new FakeCircle()
  const fake: DepositFake = {
    fetch: evm.route(combineFetch(Object.fromEntries(hosts), node.fetch)),
    mine: () => node.mine(),
    chain: node,
    usdc,
    circle,
    evm,
    venue,
  }
  return makeToolRig(
    (deps) => defineHyperliquidDeposit({ ...deps, fetch: circle.route(deps.fetch) }),
    fake,
    (joined) => joined.chain.requestsOf("eth_sendRawTransaction").map(([raw]) => String(raw)),
    rest,
  )
}

/** Gives the wallet `main` an allowance of `units` of the USDC to the messenger of `network`, as an approval that landed would. */
export function allow(rig: Pick<DepositRig, "fake">, units: bigint, network: HyperliquidNetworkKey = "testnet"): void {
  rig.fake.usdc.allowances.set(allowanceKey(network), units)
}

/** The data an `allowance(address,address)` call starts with. */
const ALLOWANCE_SELECTOR = "0xdd62ed3e"

/**
 * Runs `change` just before the `nth` read of an allowance that the call makes (counting from 1): the first is the build
 * `execute` makes before it asks anyone, the second the check under the ledger's lock.
 */
export function onAllowanceRead(rig: DepositRig, nth: number, change: () => void): void {
  let reads = 0
  rig.beforeRequest = (method, params) => {
    // The venue's requests have no JSON-RPC method or parameters.
    const call = params?.[0] as { data?: string } | undefined
    if (method === "eth_call" && call?.data?.startsWith(ALLOWANCE_SELECTOR) && ++reads === nth) change()
  }
}

/** The raw arguments of an approval of 10 USDC on Base Sepolia for a deposit to testnet by the wallet `main`. */
export function approveArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    network: "testnet",
    chain: "base-sepolia",
    account: "main",
    kind: "approve",
    amount: "10",
    max_fee: MAX_FEE,
    ...changes,
  }
}

/** The raw arguments of a deposit of 10 USDC from Base Sepolia to the perp balance on testnet by the wallet `main`, whose Circle ceiling is above what the fake quotes (0.201 USDC). */
export function depositArgs(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return approveArgs({ kind: "deposit", to: "perp", max_circle_fee: "300000", ...changes })
}

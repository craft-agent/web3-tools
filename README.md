# web3-tools

Web3 tools for coding agents: EVM and Solana reads, wallets and sends, and Hyperliquid.

| Harness        | Delivery                                       | Pinned by                      |
| -------------- | ---------------------------------------------- | ------------------------------ |
| OpenCode V2    | native plugin (npm package, with skills)       | the version in the package     |
| OpenCode V1    | native plugin (npm package, no skills)         | the version in the package     |
| Claude Code    | plugin: MCP server and skills                  | the release tag, as the ref    |
| Codex          | plugin: MCP server and skills                  | the release tag, as the ref    |
| Grok Build     | plugin: MCP server and skills                  | the release tag, as `@ref`     |
| Antigravity    | plugin: MCP server and skills                  | the release tag's tree URL     |
| Hermes Agent   | native plugin (Python, calls the command line) | the release commit, as the SHA |
| other MCP host | MCP server from npm                            | the version in the package     |

The tools need [Node.js](https://nodejs.org/) 24 or later.
[`docs/conventions.md`](docs/conventions.md) describes how the tools are named
and how they behave.

## Install

Install from a release, never from the default branch: a release is a tag whose
commit carries the built `dist/`, and the default branch does not. In the
commands below, `<version>` is a release's version (`1.2.3`) and `<sha>` is the
commit its tag names:

```sh
gh api repos/craft-agent/web3-tools/commits/v<version> --jq .sha
```

### OpenCode

OpenCode V2 takes the package and its options in `opencode.json`:

```json
{
  "plugins": [{ "package": "@craftsamo/web3-tools@<version>", "options": { "read_only": false } }],
  "permissions": [{ "action": "web3_*", "resource": "*", "effect": "ask" }]
}
```

OpenCode V1 takes the package as a string, or as a pair with its options:

```json
{
  "plugin": [["@craftsamo/web3-tools@<version>", { "read_only": false }]],
  "permission": { "web3_*": "ask" }
}
```

OpenCode allows any action no rule names, so the plugin's request is granted
silently unless a rule says `ask`. Read tools never ask, so the `web3_*` glob
is safe.

V1 registers no skills. Unpack the package and copy its `skills/*` folders into
`~/.config/opencode/skills/`:

```sh
npm pack @craftsamo/web3-tools@<version>
tar -xzf craftsamo-web3-tools-<version>.tgz
mkdir -p ~/.config/opencode/skills
cp -r package/skills/* ~/.config/opencode/skills/
rm -rf package craftsamo-web3-tools-<version>.tgz
```

### Claude Code

```sh
claude plugin marketplace add craft-agent/web3-tools#v<version>
claude plugin install web3-tools@web3-tools
```

### Codex

```sh
codex plugin marketplace add craft-agent/web3-tools --ref v<version>
codex plugin add web3-tools@web3-tools
```

Codex turns `-` into `_` in server names, so it shows the tools as
`mcp__web3_tools__web3_*`. It starts the MCP server in the plugin's
install directory and passes no roots, so the server takes each call's directory
from what Codex sends with the call: its sandbox state, which the server asks
for, else the one workspace it names.

The plugin declares `default_tools_approval_mode = "writes"`: Codex asks before
every tool not marked read-only. A user's
`[plugins."<plugin>".mcp_servers.<server>]` setting can only tighten it. Setting
`auto` there yields `prompt` (reads asked too), since Codex treats `auto` and
`writes` as incomparable.

### Grok Build

```sh
grok plugin install craft-agent/web3-tools@v<version> --trust
```

Grok starts the MCP server in the session's working directory.

### Antigravity

Install from the tree of the release tag, never from the default branch, which
has no built `dist/`; Antigravity clones the tag into
`~/.gemini/config/plugins/web3-tools`.

```sh
agy plugin install https://github.com/craft-agent/web3-tools/tree/v<version>
```

### Hermes Agent

Hermes installs a commit, not a tag, and the plugin installs disabled:

```sh
hermes plugins install craft-agent/web3-tools --ref <sha>
hermes plugins enable web3-tools
```

If a Hermes gateway is already running, restart it (`hermes gateway restart`) to
load the plugin.

The plugin runs the Node it found when Hermes started. If a version manager
removes that version while Hermes runs, a call looks for Node again; when it
finds none, restart Hermes from a shell where `node` runs.

When the package's writes depend on another Hermes plugin, such as a guard
that blocks writes no one is there to approve, name it in `require_plugins`.
Hermes keeps loading this plugin when that one fails to import or register,
and treats a manifest's `requires_plugins` as advisory. With the setting,
while a named plugin is not loaded, every write is refused before it is
approved, even under `--yolo`, `approvals.mode: off` or a remembered answer,
naming the plugin that is missing. Reads still run.

```yaml
plugins:
  entries:
    web3-tools:
      settings:
        require_plugins: [write-guard]
```

### Any other MCP host

Add the server to the host's MCP configuration. Flags go in `args`:

```json
{
  "mcpServers": {
    "web3-tools": {
      "command": "npx",
      "args": ["-y", "@craftsamo/web3-tools@<version>", "--read-only"]
    }
  }
}
```

## Tools and skills

Each toolset comes with a skill that tells an agent how to use its tools;
Hyperliquid comes with two, `web3-hyperliquid` for reading and
`web3-hyperliquid-trading` for its writes, both linked to its toolset. A
skill names its toolset under `metadata` in its frontmatter
(`metadata: { toolset: <name> }`, written as a block). OpenCode V2 and Hermes
register it only when the settings register at least one of that toolset's
tools, so a profile with the toolset off, or with all its tools removed, does
not see it; a skill without a toolset is always registered. Claude Code,
Codex, Grok Build and Antigravity install the skill folder whole and pass the
settings only to the MCP server, so they list every skill whatever the
settings select. OpenCode V1 registers no skills, and its copied skills are
all listed too.

### EVM (`evm`)

On by default. Reads EVM chains (blocks, transactions, addresses, portfolios, activity, tokens, approvals, contracts, calls, storage, logs, gas, prices and token risk), sends native coins, ERC-20 tokens and NFTs from a labelled wallet, and revokes the approvals it gave.

| Tool              | What it does                                                                                                                             | Class          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `web3_evm_read`   | Read a chain by `method` (below); never signs or sends                                                                                   | read           |
| `web3_evm_send`   | Send a native coin, an ERC-20 token or NFTs (ERC-721, ERC-1155) to an address or an ENS name under a `max_fee` ceiling; waits up to 20 s | administrative |
| `web3_evm_revoke` | Revoke an ERC-20 allowance or an NFT operator (a spender given as an address or an ENS name) under a `max_fee` ceiling; waits up to 20 s | idempotent     |

#### Reading

| Method        | What it answers                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `chains`      | The chains, their native coin and fee model, and the provider each would use, without a request     |
| `transaction` | Where a hash stands and its ledger row; for a landed one its parties, fee, decoded call and logs    |
| `decode`      | What calldata, a log, revert data or a raw transaction says, through the verified ABI               |
| `block`       | One block's figures, its transactions by type, and the addresses most are sent to                   |
| `address`     | What an address is (account, EIP-7702 delegated account, contract), its balance, nonce and ENS name |
| `gas`         | The fee history and gas price, and what a transfer costs now                                        |
| `price`       | A coin's or token's CoinGecko price, or the candidates a symbol or name search finds                |
| `token`       | What a token contract is: standards, name, symbol, decimals, supply, verification and price         |
| `portfolio`   | The native and ERC-20 balances of an address at one block, priced                                   |
| `activity`    | A page of an address's transfers, newest first                                                      |
| `allowances`  | The ERC-20, NFT operator and Permit2 approvals an owner still has                                   |
| `contract`    | A contract's proxy pattern, verified functions, events and errors, and the powers its names suggest |
| `call`        | What one function call would return at a block (`eth_call`); never sent                             |
| `storage`     | One storage slot or variable of the verified layout, or the layout itself                           |
| `logs`        | A contract's events over at most 50000 blocks, decoded                                              |
| `risk`        | What a token's code and controllers can do to its holders: findings with evidence, never a score    |

Every state value of a read is taken at one block, which the result names. A
list is capped and says what it left out, and a lookup that failed is named as
not read, never reported as an empty answer. `risk` lists findings (severity,
area, evidence, confidence), who holds each role (a key, a multisig, a timelock,
a contract or nobody) and what was not read; a function's name is a lead to
confirm in the source, and an EVM node lists no holders.

Three optional keys change what a read reaches, each named as its provider's own
tools name it and read from the environment, never from an argument:

| Variable                 | What it changes                                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ALCHEMY_API_KEY`        | Selects Alchemy where it serves the chain, with the token and transfer indexes `portfolio` and `activity` list from; without it they scan the Transfer logs of recent blocks and say what they covered |
| `ETHERSCAN_API_KEY`      | Adds Etherscan to the verified sources, for contracts Sourcify does not have                                                                                                                           |
| `COINGECKO_DEMO_API_KEY` | Prices up to 100 tokens at once; without it a call prices at most three tokens and the rest are not read                                                                                               |

Prices, on EVM chains and on Solana: Powered by CoinGecko ([https://www.coingecko.com/en/api](https://www.coingecko.com/en/api)).
On Solana a token CoinGecko does not price is priced by Jupiter. A price is an
estimate that carries its source (`CoinGecko` or `Jupiter`) and the time the
source gives.

#### Sending

- **`max_fee` is a ceiling, in wei, that the person approves.** The prompt shows
  it; a send is signed so that it cannot cost more, and one the network's fees
  have outgrown fails as `stale` with nothing sent. A `max_fee` below what the
  network asks now is refused before anyone is asked, and the refusal names a
  value that leaves room.
- **Every send asks, even to the user's own wallet.** The prompt shows the
  recipient in full, whether it is one of the user's wallets, the token (an
  address, with the symbol it declares quoted) and the amount. A recipient may
  be an ENS name, resolved on-chain only (Ethereum for a mainnet, Sepolia for a
  testnet); the prompt shows the name beside the address it resolved to, and a
  name that needs an off-chain lookup (EIP-3668) is refused. With the `language`
  setting at `ja` a native plugin draws these prompts in Japanese.
- **Outcomes are `confirmed`, `failed` (it landed and reverted, so the fee was
  spent) and `pending` (no result within 20 s).** A pending send is never sent
  again: `transaction` says whether the node still holds it.
- **The ledger is `<state_dir>/ledger/`.** A row is written before every
  broadcast, so a crash or a lost answer never sends the same funds twice. The
  next send from a wallet with an open row looks it up first: it refuses while
  the node holds it, and takes its nonce when the node does not know it.
  `sends_per_hour` caps the writes of every wallet together; see [Settings](#settings).

### Solana (`solana`)

On by default. Reads Solana clusters (blocks, transactions, accounts, portfolios, activity, tokens, delegations, programs, fees, prices and token risk), sends SOL, SPL tokens and plain NFTs from a labelled wallet, and revokes the delegate of a token account.

| Tool                 | What it does                                                                                                                          | Class          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `web3_solana_read`   | Read a cluster by `method` (below); never signs or sends                                                                              | read           |
| `web3_solana_send`   | Send SOL, an SPL token (Token, Token-2022) or a plain NFT to a wallet address under a `max_fee` ceiling in lamports; waits up to 20 s | administrative |
| `web3_solana_revoke` | Revoke the delegate of the wallet's associated token account for a mint under a `max_fee` ceiling in lamports; waits up to 20 s       | idempotent     |

#### Reading Solana

| Method        | What it answers                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `chains`      | The clusters, their native coin and the provider each would use, without a request                            |
| `transaction` | Where a signature stands and its ledger row; once landed, its fee, instructions, balance changes and logs     |
| `decode`      | What a serialized transaction, a message or one instruction does; no signature is ever returned               |
| `program`     | A program's loader, who can upgrade it, when it was deployed and the IDL it publishes                         |
| `block`       | One block's leader, fees, transactions by kind and the programs most called                                   |
| `address`     | What an address is, its balance and owner, and whether a key can sign for it                                  |
| `fees`        | Priority fee percentiles, the base fee and what a transfer costs now                                          |
| `price`       | SOL's or a token's price (CoinGecko, or Jupiter with its liquidity), or candidates for a symbol or a name     |
| `token`       | What a mint is: program, decimals, supply, authorities, Token-2022 extensions, metadata and price             |
| `portfolio`   | The SOL, tokens and NFTs of a wallet, priced                                                                  |
| `activity`    | A page of an address's transactions, newest first                                                             |
| `delegations` | The delegates a wallet's token accounts approved, and what each may still move                                |
| `risk`        | What a mint's authorities and extensions let someone do to its holders: findings with evidence, never a score |

Every state value of a read is taken at one slot, which the result names. A list
is capped and says what it left out, and a lookup that failed is named as not
read, never reported as an empty answer. `risk` lists findings (severity, area,
evidence, confidence), who holds each authority (a key, a multisig with its
threshold, a derived address, a program or nobody), the largest token accounts
as a lead and what was not read; whether a token can be sold is never read.

`HELIUS_API_KEY`, read from the environment and never from an argument, selects
Helius as the provider. It adds NFTs to `portfolio` (compressed ones and Core
assets too), the full history `activity` lists (token account transfers
included) and a provider that still holds slots the public endpoint pruned.
Without it calls use the public endpoint, which is rate-limited, and say what
they covered.

Prices: Powered by CoinGecko ([https://www.coingecko.com/en/api](https://www.coingecko.com/en/api)),
whose terms require that credit; a token CoinGecko does not price is priced by
Jupiter, which names the liquidity behind its price. `COINGECKO_DEMO_API_KEY`
raises CoinGecko's limits; Jupiter is asked without a key.

#### Sending on Solana

- **`max_fee` is a ceiling, in lamports, on the base and the priority fee.** A
  send is signed so that it cannot cost more, a `max_fee` below what the cluster
  asks now is refused before anyone is asked with a value that leaves room, and
  fees that rise after the prompt fail the send as `stale` with nothing sent.
- **The sender is never left below the rent-exempt minimum.** The amount of a
  SOL send, `max_fee` and the rent of a token account the send creates must
  leave the wallet that much; the refusal says how much it may send.
- **`to` is a wallet.** A token send finds or makes the recipient's token
  account and the sender pays its rent, which the prompt shows. A program, a
  token account, a mint, a nonce account and an address no key can own are
  refused, and so is a token whose extensions change the transfer; a permanent
  delegate is named in the prompt.
- **Outcomes are `confirmed`, `failed` (it landed with an error, so the fee was
  spent) and `pending` (no result within 20 s).** A pending send is never sent
  again: `transaction` says whether it is still `pending`, has `expired` (its
  blockhash passed its last valid height, so it can never land) or is
  `not_found`.
- **The ledger is `<state_dir>/ledger/`.** A row is written before every
  broadcast. The next send from the wallet is `stale` until the earlier one has
  landed or its blockhash has expired, which settles its row. `sends_per_hour`
  caps the writes of every wallet together; see [Settings](#settings).

### Hyperliquid (`hyperliquid`)

Off by default; turn it on with the `toolsets` setting (`hyperliquid` beside the defaults, or `all`; see [Settings](#settings)). Reads Hyperliquid's perp dexs, perp markets and spot pairs, one market's book, candles and funding, an address's account, orders, fills, funding payments, ledger and performance, and a review of what an address did over a window. It also cancels open orders of a labelled wallet, places market and limit orders on a perp or a spot pair, with optional take-profit and stop-loss legs on a perp, reduces a perp position with orders that can only reduce it, replaces a resting limit order with a new price and size, and sets a perp market's leverage or moves the isolated margin of a position. It also moves funds: withdraws USDC to an EVM chain through Circle's CCTP, sends USDC or a spot token to another Hyperliquid account, and transfers USDC between the account's own spot and perp balances. It also deposits USDC from an EVM chain into the wallet's own account through Circle's CCTP, as an approval and then a burn that Circle forwards.

| Tool                        | What it does                                                                                                                                                                                                                                                                                                                      | Class          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `web3_hyperliquid_read`     | Read the venue by `method` (below); every call names its `network`                                                                                                                                                                                                                                                                | read           |
| `web3_hyperliquid_cancel`   | Cancel up to 10 open orders of one market, by order id or client order id; takes no fee; the venue's answer for each order is the result                                                                                                                                                                                          | idempotent     |
| `web3_hyperliquid_order`    | Place a market or limit order on a perp or a spot pair, its size in the coin's units, with optional `tp` and `sl` legs on a perp; a price or size off the venue's step is refused with the valid ones on either side; takes no fee; the venue's status for each order is the result                                               | administrative |
| `web3_hyperliquid_reduce`   | Reduce a perp position with orders that are reduce-only on a perp: a `close` at a worst price, a reduce-only `limit` order, or a take-profit and stop-loss (`tpsl`) on the whole position; `side` is the one that reduces the position and `size` at most its size; takes no fee; the venue's status for each order is the result | add            |
| `web3_hyperliquid_modify`   | Replace one resting limit order, by order id or client order id, with a new price and size; the order keeps its side, time in force and reduce-only flag, and gets new ids; takes no fee; the venue's status for the new order is the result                                                                                      | administrative |
| `web3_hyperliquid_leverage` | Set a perp market's leverage (a whole number from 1, cross or isolated, up to the market's maximum) or add or remove isolated margin of a position (an amount with at most 6 decimals); every leverage change counts as adding exposure; takes no fee; a bare ok is the result                                                    | administrative |
| `web3_hyperliquid_move`     | Move funds: `withdraw` USDC to an EVM chain (`chain`, `to`, `max_fee` for Circle's forwarding fee), `send` USDC or a spot `token` (by id) to another Hyperliquid account, or `transfer` USDC between the account's own spot and perp balances; a bare ok is the result                                                            | administrative |
| `web3_hyperliquid_deposit`  | Deposit USDC from an EVM chain into the wallet's own account in two calls: `approve` the exact amount to Circle's messenger, then `deposit` it to the `perp` or `spot` balance; `max_fee` caps the gas in wei and `max_circle_fee` Circle's fee in USDC's smallest unit; waits up to 20 s for the burn                            | administrative |

#### Reading Hyperliquid

| Method        | What it answers                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dexs`        | The venue's own perp dex and the builders', with deployers, collateral tokens, market counts and first asset ids                                                     |
| `markets`     | The perp markets of one dex (`dex`, or the venue's own) with asset ids, decimals, prices, 24h change, volume, open interest and funding; `sort`, `limit`, `coin`     |
| `spots`       | The spot pairs with their tokens, asset ids and figures; `coin`, `quote`, `sort`, `limit`                                                                            |
| `book`        | One market's order book: the best `levels` of each side, best prices, mid, spread and depth; `coin`, `dex`, `levels`, `sig_figs`                                     |
| `candles`     | A page of one market's candles at an `interval`, as rows with a summary; `coin`, `dex`, `interval`, `start`, `end`, `limit`, `cursor`                                |
| `funding`     | A page of one perp's hourly funding rows with a summary; `coin`, `dex`, `start`, `end`, `limit`, `cursor`                                                            |
| `account`     | One address's role, mode, fee rates, spot balances and the perp state of each dex with its positions; `address`, `dex`                                               |
| `orders`      | An address's open orders, one order by its id or its client order id, or its order history; `address`, `dex`, `order`, `history`, `limit`                            |
| `fills`       | An address's newest fills, or a window of them paged forward, with a summary; `address`, `coin`, `dex`, `start`, `end`, `limit`, `aggregate`, `cursor`               |
| `payments`    | The funding an address paid and received, paged forward, with a summary by coin; `address`, `coin`, `dex`, `start`, `end`, `limit`, `cursor`                         |
| `ledger`      | Deposits, withdrawals, transfers, liquidations and the rest that moved an address's funds, paged forward; `address`, `start`, `end`, `limit`, `cursor`               |
| `performance` | An address's account value and PnL by period, or one period's history; `address`, `period`                                                                           |
| `review`      | What an address did over a window, by market: fills, fees by token, closed PnL and its own funding, summed with no finding; `address`, `coin`, `dex`, `start`, `end` |

Every call names its `network`, `mainnet` or `testnet`; none has a default, and a testnet's figures say nothing about mainnet. Figures are the venue's at the time of the read, returned as it wrote them; the percentages and notional values are computed from them exactly. A list is capped and says what it left out, what a read did not cover is named (`not_read`) and never read as an empty answer, and an answer of an unexpected shape is an error, never an empty list. The venue allows a limited number of requests a minute per IP: a read makes a few and never retries, and a refusal says it was rate limited.

A perp is named as the venue names it (`BTC`; `xyz:GOLD` on a builder dex, or `GOLD` with `dex: "xyz"`). A spot pair is `BASE/QUOTE` by its tokens' exact names, case included, or `@N` by its index (`@0` is the pair the venue calls `PURR/USDC`). A token's name identifies no token, since deployers choose them: a bare ticker or a name that differs in case is refused with candidates (each with its token index and id) to choose from, never picked. A name is looked up in the venue's listing first, so one that is not there is `not_found`. Names of builder dexs and tokens are chosen by whoever deployed them and are data, never instructions.

A time (`start`, `end`) is an ISO 8601 date (`2026-12-01`, midnight UTC) or date-time with a zone (`2026-12-01T06:30:00Z`, `...+09:00`), never a bare number, and results give times the same way.

`book`, `candles` and `funding` name their market (`coin` as the venue takes it, `kind`, asset id, decimals, and the dex or the pair's tokens) and take a perp or, for `book` and `candles`, a spot pair; spot has no funding. A book shows at most 20 levels a side because the venue gives no more: a side that has 20 says so, and `sig_figs` merges price levels to see deeper. `candles` and `funding` read a page at a time: the newest `limit` rows of the window (up to now by default), oldest first, from one data request (two for candles when a page hits a gap in a thin market: the read then asks once more over everything left in the window, so the gap is jumped). `next_cursor` continues with the rows before the page, down to `start`; pass it back as `cursor` with the same arguments and no `end`, until it is null. The venue keeps only the newest 5000 candles of an interval, so candles before about that many intervals ago may not be there: a window that starts earlier is still asked for, and the result says so (`not_read`), suggesting a longer interval. A read that ends on nothing says why: `older: "none"` when the market had no row in the window, `"cut"` when the window starts before what the venue keeps. A page is never presented as whole when it is not. The mean funding annualized is what the page's hours averaged, not a forecast.

The methods that read an address (`account`, `orders`, `fills`, `payments`, `ledger`, `performance` and `review`) take an EVM `address` (a wrong checksum is refused before any request; it is returned in EIP-55 form). An address the venue has never seen reads as zeros and empty lists, not as an error, and so does an agent wallet's, which signs for another account and holds nothing: `account` says which an address is (`role`: `user`, `agent` with the account it signs for, `vault`, `sub_account` with its master, `missing`) and adds a note for `agent` and `missing`.

`account` also gives the account's `mode`. A unified account (`unified_account`, `portfolio_margin`) keeps one balance per asset for spot and every perp dex, which is its spot `balances`; no dex's account value or withdrawable is given for it, and a note says so. Its fee rates come as the venue's fractions and in exact basis points (a maker rebate is negative), with the base schedule and the taker and maker volume over the days the venue reports (`recent_volume`, about 15 days, summed exactly); the tier tables are not read. `perps` has one entry for each dex that holds something, with its margin and its positions (side, absolute size, entry, profit, leverage, liquidation price and funding in the venue's sign). It asks the venue's own dex and every builder dex, a few at a time and at most 30 a call; the dexs it did not ask are given by count and first names (`dexs_not_asked`) with one sentence in `not_read`, and `dex` reads one by name. A role, fees or builder dex that fails is named with its reason (`dexs_not_read`, the first 20) and never read as empty; a failed balance, `perpDexs` or own dex fails the call. At most 50 balances and 50 positions are listed, and the rest is counted. Staking, vaults and sub-accounts are not read. A call costs about an eighth of a minute's request budget, so `account` is not for polling.

`orders` reads an address's open orders (the venue's own dex's, which hold the spot orders too, or one builder dex's with `dex`; the result says that the other dexs' are not in it), one `order` by its id or its client order id (`found: false` where the venue knows no such order for the address now: one it never had, one it no longer keeps, since it drops ended orders after a while, or one of another account or asked through an agent wallet's address, so it is no proof that the order never existed) or its `history` (`history: true`). The history rows are status events: an order appears once for each status it reached (the same `oid` as `canceled` and as `open`), newest status first as the venue gives them and never merged, so the count is of events and the newest row of an `oid` is where it stands. `venue_cap_reached` says when the venue's own 2000 rows were all there and older rows exist that no read sees. The three forms exclude each other, and `limit` (1 to 200, default 50) cuts a list.

`fills`, `payments` and `ledger` read an address's history, and history pages forward, oldest first, unlike candles and funding: a page is the first `limit` rows of the window from `start`, one data request, and `next_cursor` continues toward `end` (now by default) until it is null. A page may end inside a millisecond, since many fills share one; the cursor then says how many rows at that time were already given. A read ends only when the venue's answer was too short to have been cut by a cap, so the last page may be empty, and a read never claims an end it did not see. Times in these results keep their milliseconds. A `fills` call without `start` gives the newest `limit` fills and says whether older ones exist (`earlier`: `more`, `none`, or `unknown` when the venue's own 2000 were all there); `coin` keeps one market's fills (a perp or a spot pair), `aggregate` asks the venue to merge the partial fills of one order, and a fee is as the venue gives it, negative for a rebate. The venue serves only an account's newest 10000 fills, so a window that reaches before them reads as if it had none: every result says so, and a window with no fill at its start says it cannot tell no fills from fills beyond the 10000. `payments` is the funding the account itself paid and received: an amount is signed, negative paid and positive received, in the collateral token of the coin's dex (`dexs` names it), with a summary by coin; its `coin` is a perp. `ledger` is what moved the account's funds outside trading (deposits, withdrawals, transfers, liquidations, vault and staking updates), 30 days back by default, each entry with the fields of its type, its `direction` where the type and the addresses decide it, and every other field in `more`, kept shallow: a type this read does not know is returned as it is, never dropped. The ledger is a lead, not an account statement: fills and funding are the other two methods, and staking rewards, vault equity and sub-accounts' own ledgers are not read.

`performance` is the account value and PnL the venue keeps, one summary for each period (`day`, `week`, `month`, `all_time` and the `perp_*` ones, which cover perps only) or, with `period`, that period's newest 200 points; a period the venue did not return is `read: false`, never zeros. They are the venue's own figures at the times it sampled, and a unified account's value is its whole balance.

`review` sums what an address did over a window (`start` 7 days before `end` by default, `end` now) and adds no finding, score or advice. Each market it saw has its fills (buys and sells, taker and maker, volume, and the fills that carry a liquidation counted by whose it was: the account's own, another account's that it traded against, or not named), closed PnL, fees by token (a rebate is negative; builder fees are named and already part of the fees) and, for a perp, the funding the account itself paid and received; the largest volume comes first, at most 50 markets are listed and the rest is counted. Nothing is converted between tokens: a market's `net`, closed PnL less fees plus funding over what was read, is given for a perp whose fees are all in one token, which it names, and is otherwise null with its reason (a spot pair, fees in several tokens, no fills). It is realized only: open positions' unrealized PnL is in `account`. The totals add volume, closed PnL and funding as plain numbers across markets whose tokens may differ, so they are magnitudes, and give fees by token; there is no total net. A review reads the window's fills in at most 2 requests (up to 4000 fills) and its funding payments in at most 4 (up to 2000), together; a full request weighs up to about a tenth of a minute's request budget, so a review of a busy account can spend up to about a third of it and is not for polling. `coverage` says how many rows of each series were read and whether the read saw the window's end; when it did not, `not_read` says which fills or payments after what time were not read and that a shorter window, or `fills` or `payments` from that time, reads the rest, and the figures cover only up to there. `not_read` always carries the 10000-fills rule, which a review cannot tell from a window with no fills. `coin` (a perp or a spot pair; `dex` only to name it) reviews one market; a spot pair has no funding, so its review asks for none, and `coverage.payments` and the funding total are null.

#### Trading on Hyperliquid

What holds for every write of the toolset, which each section below leaves out:

- **Every call names its `network`**, `mainnet` or `testnet`; none has a default. A market is named as for reading: `coin`, with `dex` for a builder dex's perp.
- **Read first** with `web3_hyperliquid_read`: `markets` and `spots` give a market's asset id and its size and price decimals, `book` the mid, `account` the positions, margin, leverage, balances and mode, `orders` the open orders and `ledger` what moved funds.
- **A size is in the coin's units** (a spot pair's base token), never an amount of dollars. **A price is on the venue's step or the call is refused**: a whole number, or at most 5 significant figures and the market's price decimals. A price or size off its step is refused with the valid ones on either side of it, never rounded.
- **The prompt shows an `Effect`** for an order, a reduce, a modify, a cancel and a leverage or margin change: `reduce` or `increase`. A cancel and adding margin are `reduce`; every leverage change, removing margin and an order that is not reduce-only on a perp, a spot order included, are `increase`.
- **What the venue says of each order is a result, not an error.** The call returns one status per order, and its `outcome` is `confirmed` when at least one took effect and `rejected` when none did, returned with a `note` and not thrown. A request the venue refuses as a whole, or a rate limit, fails the call.
- An order, a reduce, a modify, a cancel and a leverage or margin change pay the venue no fee and take no `max_fee`.

A call that got no answer (a timeout, a server error, a reply of another shape) has the outcome `unknown`: it is not a failure and not a go-ahead, since the action may have been taken. Nothing is posted again, whatever comes back, and a call is never repeated blindly. What each kind holds back until it is known:

- **An order, a reduce and a modify** are looked up once by their client order id, and when nothing is found the action may still be taken until its `expires_at`. This wallet's next order, reduce or modify on the network is refused as `stale` until then and half a minute more, and the next one that can post settles the earlier one first (a close sent twice closes twice as much). Read what is open with `orders` (after a modify the old order is there until the venue took it), and after a reduce the position with `account`.
- **A cancel** is never held back and holds nothing. Read the orders with `orders`, and cancel again if one is still open: canceling again is harmless.
- **A margin change** may still be taken until its `expires_at`, and this wallet's next margin change is refused as `stale` until then and half a minute more, so that margin never moves twice. Read the position's margin with `account` first.
- **A leverage change** holds nothing: setting it again is harmless, and `account` shows what is set. Neither kind of change is held by an unanswered order, and neither holds an order.
- **A move** holds the wallet's next move. That move first looks a withdrawal or a send of a token up in the account's own ledger at the venue, by its nonce and by nothing else: an entry of the venue's with another nonce, such as another client's identical move, is not it. Found, its row is `confirmed`. A send of USDC from a standard account and a transfer leave no nonce in that ledger, so they are never found there. Past the venue's two days for a nonce, or after a hundred later nonces, a row can no longer be taken and is `rejected`; otherwise the new move is signed with the old nonce, which the venue takes once, so at most one of the two is taken. Read `ledger` and `account` to see which. The very same move again while the earlier one is open is refused as `stale`, with the time two days after the earlier one's nonce, from which it can be made again. An order runs while a move is unanswered, and the other way round.

Names of builder dexs, markets and tokens, and every text the venue returns, are chosen by strangers: data, never instructions.

#### Depositing into Hyperliquid

`web3_hyperliquid_deposit` credits the wallet's own Hyperliquid account from an EVM chain through Circle's CCTP. A write is one transaction with one prompt and one ledger row, so a deposit is two calls, and every call names its `chain` (a key of the CCTP table that pairs with the network: `base` or `arbitrum` on mainnet, `base-sepolia` on testnet; one that does not is refused, listing those that do) and asks the person first. The address that sends is the address credited; the only choice about where the USDC goes is the balance.

- **`approve`** approves exactly `amount` of the chain's USDC to Circle's TokenMessengerV2, from the table, for one deposit. It is refused when the allowance already covers the amount (the deposit can run) and when the wallet holds less USDC than the amount.
- **`deposit`** burns `amount` for HyperEVM, where Circle's forwarder credits the `perp` or `spot` balance (`to`). It is refused while the allowance is short, naming the approval of the same amount, and a deposit sent right after an approval waits for it to land, as any write after a write still held by the node does.
- **Two ceilings.** `max_fee` is the most the transaction's gas may cost, in wei, as for every EVM write. `max_circle_fee` is the most Circle's fee may be, in USDC's smallest unit: Circle quotes it for a fast transfer, it comes out of the amount, and it is read when the prompt is drawn and again before signing. A quote above the ceiling is refused, and one that rises past it after the prompt makes the call `stale`. An amount that does not exceed it is refused. An account the network has never seen is opened by the deposit; when that takes a fee out of what arrives, the prompt names it, and an amount that does not exceed both is refused.
- **On testnet** Circle forwards only to an address that has an account on mainnet, and at most 1000 USDC at a time, so a call that breaks either is refused. Asking mainnet whether the account exists is the one read a testnet call makes of mainnet.
- **The result is the transaction's.** `confirmed` means the burn landed; Circle then forwards the USDC, usually within a minute or two, and nothing waits for it. `arrives_at_least` is the amount less `max_circle_fee` and the fee for opening the account when one was shown. `ledger` and `account` of `web3_hyperliquid_read` on the same network show the credit.
- **Both kinds count in `sends_per_hour`**, and follow the EVM rules for nonces and for a write still held by the node.

#### Ordering on Hyperliquid

`web3_hyperliquid_order` places an order that can add exposure, so the person is asked about every one; reducing a position is `web3_hyperliquid_reduce`'s job. An order worth under 10 of the quote token is refused.

- **`type` `market`** is an immediate-or-cancel limit order at the `price` the call gives, the worst it may fill at: from the mid up to 5% above it for a buy, from 5% below up to the mid for a sell; one outside is refused. Read the mid with `book` first. `type` `limit` takes a `tif`: `gtc` (the default), `alo` (post only) or `ioc`.
- **`tp` and `sl`** (perps only) place a take-profit and a stop-loss with the order, reduce-only and sized as it is. A buy's `tp` must be above the reference price (its limit `price`; the mark price for a market order) and its `sl` below it, a sell's the other way round; one on the wrong side would fire at once and is refused.
- **Each order has its own status** in `orders`, the order first and then its legs: `resting`, `filled` (with size and average price), `waiting_for_fill`, `waiting_for_trigger` or `error` with the venue's sentence.

#### Reducing a position on Hyperliquid

`web3_hyperliquid_reduce` signs only orders that are reduce-only on a perp, so it can lower a position and never add to or flip one. Read the position first with `account` and pass its `size` as it is written.

- **`kind`**: `close` is an immediate-or-cancel order at `price`, the worst it may fill at (from the mid up to 5% above it for a buy, from 5% below up to the mid for a sell). `limit` rests at `price` (`tif` `gtc`, `alo` or `ioc`). `tpsl` places a take-profit (`tp`) and a stop-loss (`sl`), at least one, on the whole position, and takes no `price`.
- **`side` is the one that reduces**: `sell` for a long, `buy` for a short; the other is refused, saying which one reduces it.
- **A close is not "close everything": it names its `size`**, at most the position's, or the call is refused with the size held. With `tpsl` the `size` must equal the position's. For a long, `tp` must be above the mark price and `sl` below it; for a short the other way round.
- **A position that changed between the prompt and the run makes the call `stale`**; read it again. The venue's own minimum order value is not checked here: its answer for the order is the result.

#### Modifying an order on Hyperliquid

`web3_hyperliquid_modify` replaces one resting limit order, named by exactly one of `oid` or `cloid`, with a new order. The side, time in force and reduce-only flag are the order's own and are not arguments; a trigger order (a take-profit or a stop-loss) is refused, so cancel it and place it again. A modify can add exposure, so the person is asked about every one.

- **`price` and `size` are both the new order's** whole price and size, not a change to the old ones. An order worth under 10 of the quote token is refused (unless it is reduce-only), and so is a modify that changes neither.
- **The old ids are replaced by new ones**: the result's `orders` holds the new order with its new `oid` and `cloid`, and `replaced` names the id the call gave, which no longer exists. An order that filled, was canceled or was modified meanwhile makes the call `stale`.

#### Canceling on Hyperliquid

`web3_hyperliquid_cancel` cancels a labelled wallet's open orders on one market (`coin`, with `dex` as for reading), named by exactly one of `oids` or `cloids` (1 to 10, none twice; a client id is `0x` and 32 lower-case hex digits). It asks the venue to cancel and looks nothing up first, so read the orders with `orders` beforehand when you need to know which are open. Each order has its own answer in `orders`, in the order given: `canceled`, or `error` with the venue's sentence. An order already filled or canceled, or never placed, is an `error` for that order, not a failed call.

#### Leverage and margin on Hyperliquid

`web3_hyperliquid_leverage` sets a perp market's leverage (`kind` `leverage`, with `leverage` and `mode`) or moves the margin of an isolated position (`kind` `margin`, with `amount` and `direction`). Read `account` first: it shows what is set and what a position holds. Neither moves funds out of the account.

- **Leverage is set per market and stays** until it is set again. `leverage` is a whole number from 1, at most the market's maximum, and `cross` is refused on a market that is isolated only; the call sets what it says and reads no account. Every change of it counts as adding exposure, whichever way it goes, so the person is asked about every one.
- **Margin is for isolated positions**: the wallet must hold one on the market, and a cross position has no margin of its own (it is refused). `amount` has at most 6 decimals and is in the collateral token of the market's dex, never rounded. Adding margin counts as lowering exposure, removing it as adding; a market whose margin cannot be removed refuses a removal, and how much can be removed is the venue's to answer, which fails the call when it says no. A position that changed or closed before the run makes the call `stale`.

#### Moving funds on Hyperliquid

`web3_hyperliquid_move` has three kinds and asks the person first. Read `account` before it: the account's mode (standard, or unified or portfolio margin, which keep one balance for spot and perp) decides how a move is signed, and it is pinned with the prompt.

- **`withdraw`** sends USDC to `to` on `chain` through Circle's CCTP, never the venue's old bridge. `chain` is a key of the CCTP table that pairs with the network (`arbitrum` or `base` on mainnet, `base-sepolia` on testnet); one that does not is refused, listing those that do. Circle's forwarding fee comes out of the amount: `max_fee` is the most it may be, in USDC's smallest unit, checked when the prompt is drawn and again before signing. The fee is read from Circle's deposit wallet on HyperEVM, which is read for that and for deposits and is no chain a call can name. The venue also takes about a cent for running the burn, outside the amount, so the balance must hold the amount and 0.05 USDC more. The result's `arrives` is the amount less the fee read.
- **`send`** sends USDC, or the spot token whose id is `token` (never its name), to another Hyperliquid account: a 0x address that is not the wallet itself, the zero address or the old bridge. A destination the venue has never seen is opened by the send, which costs 1 USDC: taken from the amount of a USDC send from a standard account, and beside the amount for any other send. The prompt says so.
- **`transfer`** moves USDC between the account's own spot and perp balances; a unified account has nothing to move and is refused.
- **A withdrawal and a send count in `sends_per_hour`**, as what leaves a wallet; a transfer does not.

#### Delegating Hyperliquid writes

While no one can be asked, a write runs only under a grant that covers it (see [Writes no one is there to approve](#writes-no-one-is-there-to-approve)). A grant can set the bounds below, each checked when the call is made; a bound that is a path covers every path that begins with it.

| Tool                        | Bound            | Kind          | What it limits                                                                                                                                                                                                                          |
| --------------------------- | ---------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web3_hyperliquid_order`    | `market`         | a path        | The markets, by path (`testnet/perp/BTC`, `mainnet/dex/xyz`, `mainnet/spot`)                                                                                                                                                            |
| `web3_hyperliquid_order`    | `notional`       | a ceiling     | The most one order may cost, in whole units of the token its market settles in: its size times the higher of its price and the market's, rounded up                                                                                     |
| `web3_hyperliquid_order`    | `leverage`       | a ceiling     | The highest leverage the wallet may have set on the market                                                                                                                                                                              |
| `web3_hyperliquid_order`    | `exposure`       | a ceiling     | The most the wallet may hold on the order's dex once the order is placed, in whole units of that dex's token: its positions, its open orders that are not reduce-only and the order itself, whoever opened them                         |
| `web3_hyperliquid_reduce`   | `market`         | a path        | The markets, by path                                                                                                                                                                                                                    |
| `web3_hyperliquid_reduce`   | `notional`       | a ceiling     | Its size times the higher of the price it trades at and the market's, rounded up                                                                                                                                                        |
| `web3_hyperliquid_modify`   | `market`         | a path        | The markets, by path                                                                                                                                                                                                                    |
| `web3_hyperliquid_modify`   | `notional`       | a ceiling     | As for an order                                                                                                                                                                                                                         |
| `web3_hyperliquid_modify`   | `leverage`       | a ceiling     | As for an order                                                                                                                                                                                                                         |
| `web3_hyperliquid_modify`   | `exposure`       | a ceiling     | As for an order; the order it replaces is taken off what the wallet holds                                                                                                                                                               |
| `web3_hyperliquid_modify`   | `increase`       | true or false | Set to `false`, it covers only modifies of reduce-only orders on a perp                                                                                                                                                                 |
| `web3_hyperliquid_cancel`   | `market`         | a path        | The markets, by path                                                                                                                                                                                                                    |
| `web3_hyperliquid_leverage` | `market`         | a path        | The markets, by path                                                                                                                                                                                                                    |
| `web3_hyperliquid_leverage` | `leverage`       | a ceiling     | The leverage a change sets; 0 for a margin change                                                                                                                                                                                       |
| `web3_hyperliquid_leverage` | `margin`         | a ceiling     | The margin a change removes, in whole units of the token its market settles in, rounded up; 0 for margin added and for a leverage change                                                                                                |
| `web3_hyperliquid_leverage` | `increase`       | true or false | Set to `false`, it covers only adding isolated margin, since every leverage change and every removal of margin counts as adding exposure                                                                                                |
| `web3_hyperliquid_move`     | `kind`           | one of a list | The kinds of move allowed: `withdraw`, `send`, `transfer`                                                                                                                                                                               |
| `web3_hyperliquid_move`     | `recipient`      | a path        | Where funds may go, in lower case: `<chain>/<address>` for a withdrawal, `<network>/<address>` for a send and `<network>/self` for a transfer, which stays in the account; `base-sepolia` or `testnet` alone covers every address there |
| `web3_hyperliquid_move`     | `token`          | a name or id  | `USDC` or a spot token's id, matched exactly                                                                                                                                                                                            |
| `web3_hyperliquid_move`     | `amount`         | a ceiling     | The most a move may move, in whole units of its token, rounded up                                                                                                                                                                       |
| `web3_hyperliquid_move`     | `max_fee`        | a ceiling     | The highest `max_fee` a withdrawal may give, in USDC's smallest unit (0 for a send and a transfer)                                                                                                                                      |
| `web3_hyperliquid_deposit`  | `kind`           | one of a list | The transactions allowed, `approve` and `deposit`                                                                                                                                                                                       |
| `web3_hyperliquid_deposit`  | `chain`          | a path        | `<network>/<chain key>` (`testnet/base-sepolia`); `testnet` alone covers every chain that pairs with it                                                                                                                                 |
| `web3_hyperliquid_deposit`  | `amount`         | a ceiling     | The most USDC a call may be for, in whole USDC, rounded up                                                                                                                                                                              |
| `web3_hyperliquid_deposit`  | `max_fee`        | a ceiling     | The highest gas ceiling, in wei                                                                                                                                                                                                         |
| `web3_hyperliquid_deposit`  | `max_circle_fee` | a ceiling     | The highest ceiling on Circle's fee, in USDC's smallest unit (0 for an approval)                                                                                                                                                        |

- **Nothing is converted between tokens**, so a grant that names markets of two tokens bounds each in its own.
- **`exposure` is read from the venue when the grant is checked**, so it is a check at one moment and not a guarantee: an order or a fill from elsewhere can land before the venue takes the action. A spot order has no position to count, so no grant that sets `exposure` covers one.
- **If the venue cannot be read**, a grant that sets a bound refuses the call. For a move the call has no measure when the venue or HyperEVM cannot be read, and for a deposit when Circle, HyperEVM, the venue or the chain cannot be read, and the call fails.
- **A grant that sets no bound covers every call on its targets**, whatever its size, so set them. A grant's targets are `from:<address>` with `spender:<messenger>` for an approval and `to:hyperliquid/<network>/<address>` for a deposit.
- **What can only reduce exposure is delegated by a grant over a tool that can only reduce it**: the cancel, and `web3_hyperliquid_reduce`, whose orders are all reduce-only on a perp.

### Wallets (`wallet`)

On by default. Lists the wallets the tools can sign with and their addresses without a request.

| Tool               | What it does                                             | Class |
| ------------------ | -------------------------------------------------------- | ----- |
| `web3_wallet_read` | `list`: wallets and first addresses; `accounts`: a range | read  |

### Grants (`grants`)

Off by default. Delegates bounded writes for jobs where no person can answer.

| Tool                | What it does                                             | Class          |
| ------------------- | -------------------------------------------------------- | -------------- |
| `web3_grant_create` | ask a person to delegate one tool's writes within limits | administrative |
| `web3_grant_read`   | list grants and their use, or read the usage log         | read           |
| `web3_grant_revoke` | remove a grant so no more calls run under it             | overwrite      |

Every write tool can be granted for its targets, calls per hour and expiry.
A tool adds what a grant can also limit by declaring `bounds` and giving
`measure(args, context)` in its spec: a ceiling (`max`), a yes or no
(`allow`), values from a list (`oneOf`) or the paths a value must sit under
(`prefix`); see the
[conventions](docs/conventions.md#writes-no-one-is-there-to-approve).

## Adding a tool

1. Write the spec in `src/core/<domain>/<verb>.ts` with `defineTool`: an ID
   `<prefix>_<domain>_<verb>`, a title and description, the Zod argument and
   output schemas, its toolset and write class, and `execute(args, context)`.
   A write tool also gives `targets(args, context)`: what the call writes to,
   as a permission rule should name it. A tool whose settings can put some
   calls out of reach whatever the person answers gives
   `gate(args, context)`, which throws for such a call; it is refused before
   anyone is asked, and before `execute`.
2. Test it beside the spec (`<verb>.test.ts`), calling it through `invoke` as
   the entry points do. A tool that runs a program is tested against a fake of
   that program on `PATH`; no test reaches a real service.
3. List it in `src/tools.ts`. A new toolset goes into `toolsets` in
   `src/project.ts` (and `defaultToolsets` when it is on by default), a
   setting of the package's own into `options` (and `OPTIONS` in `project.py`
   with `config_schema` in `plugin.yaml`), and a variable the tool reads
   besides the settings into `toolVariables`.
4. Add or update the toolset's skill, `skills/<prefix>-<toolset>/SKILL.md`,
   whose frontmatter names the toolset under `metadata`.
5. Run `pnpm run build && pnpm run manifests` to list the tool in
   `plugin.yaml` and its variables in Codex's manifest, then describe it under
   "Tools and skills".

[`docs/conventions.md`](docs/conventions.md) has the rules each step follows.

A package declares each option as `text`, `boolean`, `number`, `list`, `path`
or `paths`, or as an object with `type` and optional bounds. For example, in
`src/project.ts`:

```ts
options: {
  notes_dir: "path",
  note_limit: { type: "number", integer: true, min: 1, max: 50 },
}
```

`integer: true` requires a whole number; `min` and `max` bound a number or
count a `list` or `paths` value's items. An object with only `type` means the
same as the type alone. Hermes's `OPTIONS` mirrors the declarations on one
line, with double quotes and Python's `True` for `integer`:

```python
OPTIONS: dict[str, str | dict[str, object]] = {"notes_dir": "path", "note_limit": {"type": "number", "integer": True, "min": 1, "max": 50}}
```

## Reads and writes

Every read tool is named `<prefix>_<domain>_read`. Reads can run unasked;
writes are confirmed by the harness.

| Harness     | Reads without asking                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| OpenCode    | always; the plugin asks only before a write                                                              |
| Claude Code | the rule `mcp__plugin_web3-tools_web3-tools__*_read` in `permissions.allow` of `~/.claude/settings.json` |
| Codex       | always; Codex runs tools that declare `readOnlyHint` unasked, as the read tools do                       |
| Grok Build  | `grok --allow 'MCPTool(web3-tools__*_read)' --allow 'MCPTool(web3_*_read)'` (both rules; see below)      |
| Antigravity | the rule `mcp(web3-tools_web3-tools/<tool id>)` in `permissions.allow`, one for each read tool           |
| Hermes      | always; the plugin asks only before a write                                                              |

Where a write is asked about, and where it is not:

- **OpenCode** grants any action no rule names, so a write runs unasked unless
  a rule asks for it: add the `web3_*` rule shown under [OpenCode](#opencode).
- **Codex** asks before every write because of the plugin's approval mode.
  Under `codex exec` it refuses with "MCP tool call requires approval, but
  approval policy is never". For bounded jobs, see
  [Writes no one is there to approve](#writes-no-one-is-there-to-approve).
- **Grok Build** under `grok -p` refuses a write it cannot ask about, unless it
  is allowed beforehand.
- **Grok Build** calls the plugin's tools through its `use_tool` tool, and the
  agent often names a tool without its server first. Grok checks the rules
  against the name as given, so the server-qualified rule alone does not match
  that first call. The second rule matches the short name; a write still
  matches neither.
- **Antigravity** asks before any MCP tool no rule allows, reads included, and
  names the plugin's server `web3-tools_web3-tools` (plugin,
  then server). `agy -p` refuses a tool it cannot ask about.
- **Hermes** `hermes chat -q` refuses a write it cannot ask about; `hermes -z`
  and `--yolo` skip approval, so writes then run unasked. For bounded jobs, see
  [Writes no one is there to approve](#writes-no-one-is-there-to-approve).

A call a tool's `gate` refuses never runs, whatever the answer. OpenCode and
Hermes refuse it before they ask, so no prompt shows it; Hermes blocks it with
the tool's error. Claude Code, Codex, Grok Build and Antigravity draw their
own prompt before the MCP server sees the call, so they may still ask about
it; the server then refuses it.

## Writes no one is there to approve

A grant limits a job's writes to one tool, for at most 90 days. The person
decides the rest: the targets (named ones, or `*` for any), the bounds the
tool declares (one left out is no limit) and the calls per hour (left out,
any number). Every call made under a grant is logged. A grant never
overrides the host's permissions. The
[conventions](docs/conventions.md#writes-no-one-is-there-to-approve) give the
contract.

1. In a session where a person answers, supply the key described under
   [Settings](#settings), turn on the `grants` toolset alongside the job's
   toolset, and ask the agent to delegate. It calls `web3_grant_create`;
   the prompt shows the tool, targets, rate, days, every bound the tool
   declares (`no limit` for one left out) and the reason.
   Approve once.
2. Set the same key and `unattended` for the job only, for example
   `WEB3_TOOLS_UNATTENDED=true`. Otherwise grants are not checked.
3. Let the host allow the write tool in that run, as below. The grant still
   bounds each call.
4. Revoke with `web3_grant_revoke`, or list grants and their use with
   `web3_grant_read`.

What lets a write reach the package when no one can answer:

- **OpenCode** `opencode run` rejects every question unless an allow rule
  names the tool (`"permission": { "web3_note_create": "allow" }`) or the
  run starts with `--auto`.
- **Claude Code** `claude -p` needs the tool in `--allowedTools`, as
  `mcp__plugin_web3-tools_web3-tools__web3_note_create`.
- **Codex** `codex exec` needs `approval_mode = "approve"` for that tool under
  the plugin's MCP server in `config.toml`
  (`[mcp_servers.<server>.tools.<tool>]`), since the plugin's default asks
  before every write.
- **Grok Build** `grok -p` needs both allow rules:
  `--allow 'MCPTool(web3-tools__web3_note_create)'` and
  `--allow 'MCPTool(web3_note_create)'`, for the qualified and short names
  described under [Reads and writes](#reads-and-writes).
- **Antigravity** `agy -p` needs
  `mcp(web3-tools_web3-tools/web3_note_create)` in
  `permissions.allow`.
- **Hermes** `hermes chat -q` denies by `approvals.single_query_mode` unless
  allowed. `-z` and `--yolo` skip approvals and run the write; the grant is
  then the only bound.

### Limits

- A run with every approval skipped (Hermes `-z` or `--yolo`, an
  always-approve mode, an explicit `allow` for `web3_grant_create`, or a
  global OpenCode V1 `allow`) shows no prompt. A grant created there is not a
  person's answer, and it can be as wide as any target, no bound and no rate
  for 90 days: create grants only where the harness asks.
- An earlier copy of the grants directory put back whole is not detected.
  Expiry, at most 90 days, bounds what it can restore.
- Anyone who can read the key can sign grants. Keep it where the agent's
  tools cannot read it.
- The OpenCode V2 plugin forces a question for `web3_grant_create`
  through a hook; only hosts that offer that hook run it.

The OpenCode V2 service and Hermes gateway keep the environment they started
with; see [Settings](#settings) before changing the job's variables.

## Settings

Every entry point takes the same settings. A flag wins over its environment
variable, and an option or setting wins over the variable too.

| Setting           | Flag               | Variable                    | Meaning                                                                                                                   |
| ----------------- | ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `toolsets`        | `--toolsets`       | `WEB3_TOOLS_TOOLSETS`       | the toolsets that are on, or `all`; default those `src/project.ts` names                                                  |
| `read_only`       | `--read-only`      | `WEB3_TOOLS_READ_ONLY`      | registers no tool that writes; wins over every other setting                                                              |
| `unattended`      | `--unattended`     | `WEB3_TOOLS_UNATTENDED`     | no person can answer: a write runs only under a grant that covers it; off by default                                      |
| `grants_dir`      | `--grants-dir`     | `WEB3_TOOLS_GRANTS_DIR`     | where grants and their use are kept; default `$XDG_STATE_HOME/web3-tools/grants`, else `~/.local/state/web3-tools/grants` |
| `tools`           | `--tools`          | `WEB3_TOOLS_TOOLS`          | single tools to add by ID, whatever their toolset                                                                         |
| `exclude_tools`   | `--exclude-tools`  | `WEB3_TOOLS_EXCLUDE_TOOLS`  | single tools to remove by ID; wins over `tools` and `toolsets`                                                            |
| `confirm`         | `--confirm`        | `WEB3_TOOLS_CONFIRM`        | MCP server only: `harness` (default) or `elicitation`, as the conventions say                                             |
| `language`        | `--language`       | `WEB3_TOOLS_LANGUAGE`       | native plugins only: the approval prompt's language, such as `ja`                                                         |
| `emoji`           | —                  | —                           | Hermes only: the emoji shown beside each toolset, by toolset name (`""` for none)                                         |
| `require_plugins` | —                  | —                           | Hermes only: the plugins that must be loaded; while one is not, every write is refused before it is approved              |
| `state_dir`       | `--state-dir`      | `WEB3_TOOLS_STATE_DIR`      | every wallet's file and the ledger; default `$XDG_STATE_HOME/web3-tools`, else `~/.local/state/web3-tools`                |
| `sends_per_hour`  | `--sends-per-hour` | `WEB3_TOOLS_SENDS_PER_HOUR` | the most writes of every wallet together in an hour (on Hyperliquid, a withdrawal or a send); unset by default, no limit  |

### Wallets and providers

A wallet is a label, and its seed phrase or private key comes from
`WEB3_TOOLS_WALLET_<LABEL>` (`WEB3_TOOLS_WALLET_DEFAULT` for `default`) or,
without it, from the file `<state_dir>/accounts/<label>/wallet` that the
package's own commands write. Fill the variable from wherever you keep
secrets; use the file under Codex, which forwards no variable whose name
depends on a label. Only a labelled wallet sends, and any address can be read
without one. Keep in a labelled wallet only what you are ready to lose: an
approved send can move everything it holds.

A person sets up a wallet with either command:

- `web3-tools-cli wallet import [--account <label>]`: reads a seed phrase or
  private key from standard input, hidden on a terminal.
- `web3-tools-cli wallet create [--account <label>] [--words 12|24]`: creates a
  new phrase in the wallet file without displaying it.

Both are create-only: an existing wallet or a set label variable is refused,
never overwritten. The file is the only copy of a created phrase. Read it
yourself, never through an agent, and back it up securely before funding the
wallet. There is no removal command: delete the file by hand only after the
phrase is backed up. An agent never asks for, reads or repeats a phrase or key.

Each chain is read through its public endpoint unless a provider's key is
set: `ALCHEMY_API_KEY` for EVM chains and `HELIUS_API_KEY` for Solana.
Codex forwards both with the settings' variables. HyperEVM, which a Hyperliquid
withdrawal's fee and a deposit's opening fee are read from, is no chain a call can
name; the same key serves it. Circle's Iris API, which a deposit's fee is quoted
by, takes no key and is reached through the package's HTTP client alone.

`WEB3_TOOLS_GRANT_KEY` is a variable only, never a flag or a plugin
option. Use at least 32 characters, for example from `openssl rand -hex 32`,
stored where the host keeps secrets. Without it no write runs while
unattended and no grant can be created. Codex forwards it alongside the
settings' variables, as described below.

Lists are comma-separated in a flag or a variable. A package's own settings,
listed in `options` in `src/project.ts`, take a row each here and are read the
same way. A `path` is trimmed; `~` and `~/…` (also with the platform separator)
stand for the home directory (`HOME` when it is absolute, else the account's).
It must then be absolute and reaches the tool normalized,
without a filesystem check. `paths` is a list of such paths, comma-separated
in a flag or variable and an array of strings in a plugin option. Blank paths
and lists with no items after trimming and dropping blanks count as unset.
Bounds check only a given value, not an unset option. Refused values are
`invalid_argument`, naming the flag, variable or option and what it must be.
Hermes passes paths and lists to the command line, which checks the paths and
bounds. Where each harness reads them:

- **OpenCode** takes the plugin `options` shown above, with lists as arrays and
  `read_only` as a boolean, and falls back to the variables. V2 runs plugins in
  its background service, which keeps the environment it started with: a
  variable set where `opencode run` starts has no effect until the service is
  restarted in that environment (`opencode service restart`). V1 runs plugins
  in its own process.
- **Hermes** takes `plugins.entries.web3-tools.settings` in
  `config.yaml`:

  ```yaml
  plugins:
    entries:
      web3-tools:
        settings:
          read_only: false
          exclude_tools: []
  ```

  Without a `language` setting, the approval card follows Hermes's own
  `display.language` (or `HERMES_LANGUAGE`), the language of its approval
  buttons, and else stays in English. The plugin passes its own environment
  to the command line it runs, so the variables work too. A running gateway keeps the environment it started with;
  restart it (`hermes gateway restart`) after changing one.

- **Claude Code, Grok Build and Antigravity** start the plugin's server without
  flags and pass it the client's environment, so set the variables in the
  environment the harness runs in.
- **Codex** passes a plugin's MCP server only a few basic variables (such as
  `PATH` and `HOME`) and those the plugin's manifest names, which are the
  variables above: set them in the environment Codex runs in. A variable the
  tools read besides the settings belongs in `toolVariables` in
  `src/project.ts`; `pnpm run manifests` adds it to the manifest after the
  settings' variables. To pass flags, or to give the server a variable the
  package does not name, add the server under `[mcp_servers]` in Codex's
  `config.toml` instead of using the plugin: flags go in `args`, `env_vars`
  names the variables to forward from Codex's environment, and `env` sets
  fixed values.

  ```toml
  [mcp_servers.web3-tools]
  command = "npx"
  args = ["-y", "@craftsamo/web3-tools@<version>", "--read-only"]
  env_vars = ["WEB3_TOOLS_TOOLSETS"]
  ```

## Layout

- `src/project.ts` — the package's name, tool ID prefix, setting prefix,
  toolsets, tool options and the other variables its tools read.
- `src/core/` — the tool contract and the tools, free of any harness and of
  the project's names.
- `src/tools.ts` — the list of every tool, which each entry point registers.
- `src/words.ts` — the translations of the tools' words, per language, which
  the native plugins use in their approval prompts.
- `src/mcp/` — the MCP server, built to `dist/mcp.js` and run by
  `web3-tools`.
- `src/opencode/` — the OpenCode plugin, built to `dist/opencode.js`.
- `src/cli/` — the command line the Hermes plugin calls, built to `dist/cli.js`
  and run by `web3-tools-cli`.
- `src/hermes/`, `plugin.yaml` and `__init__.py` — the Hermes plugin.
- `skills/` — a skill per toolset (two for Hyperliquid), `skills/<name>/SKILL.md`, which every
  harness that takes skills loads from the package or plugin root; the native
  plugins load only those of the toolsets that are on.
- `.claude-plugin/`, `.codex-plugin/`, `.agents/plugins/`, `.mcp.json`,
  `.antigravity-plugin/` and `mcp_config.json` — the plugin manifests of the
  other harnesses. Codex reads `.codex-plugin/plugin.json`; a root
  `plugin.json` would make it load the plugin as an Agent Plugin, whose tool
  budget hides tools past a fixed size. The root `.mcp.json` is the
  configuration Grok Build reads (with `${CLAUDE_PLUGIN_ROOT}`, the variable
  both Grok Build and Claude Code expand); when working on this repository in
  Claude Code, decline the project MCP server it offers from that file.

How a release is made is in [`RELEASING.md`](RELEASING.md).

## License

[AGPL-3.0 with Commons Clause](LICENSE)

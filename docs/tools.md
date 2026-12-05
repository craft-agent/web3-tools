# Tools and skills

Every tool the package registers, by toolset. Each toolset comes with a skill
that tells an agent how to use its tools;
[`settings.md`](settings.md#skills-and-toolsets) says which skills each harness
registers.

## EVM (`evm`)

On by default. Reads EVM chains (blocks, transactions, addresses, portfolios, activity, tokens, approvals, contracts, calls, storage, logs, gas, prices and token risk), sends native coins, ERC-20 tokens and NFTs from a labelled wallet, and revokes the approvals it gave.

| Tool              | What it does                                                                                                                             | Class          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `web3_evm_read`   | Read a chain by `method` (below); never signs or sends                                                                                   | read           |
| `web3_evm_send`   | Send a native coin, an ERC-20 token or NFTs (ERC-721, ERC-1155) to an address or an ENS name under a `max_fee` ceiling; waits up to 20 s | administrative |
| `web3_evm_revoke` | Revoke an ERC-20 allowance or an NFT operator (a spender given as an address or an ENS name) under a `max_fee` ceiling; waits up to 20 s | idempotent     |

### Reading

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

### Sending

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
  `sends_per_hour` caps the writes of every wallet together; see [Settings](settings.md).

## Solana (`solana`)

On by default. Reads Solana clusters (blocks, transactions, accounts, portfolios, activity, tokens, delegations, programs, fees, prices and token risk), sends SOL, SPL tokens and plain NFTs from a labelled wallet, and revokes the delegate of a token account.

| Tool                 | What it does                                                                                                                          | Class          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `web3_solana_read`   | Read a cluster by `method` (below); never signs or sends                                                                              | read           |
| `web3_solana_send`   | Send SOL, an SPL token (Token, Token-2022) or a plain NFT to a wallet address under a `max_fee` ceiling in lamports; waits up to 20 s | administrative |
| `web3_solana_revoke` | Revoke the delegate of the wallet's associated token account for a mint under a `max_fee` ceiling in lamports; waits up to 20 s       | idempotent     |

### Reading Solana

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

### Sending on Solana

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
  caps the writes of every wallet together; see [Settings](settings.md).

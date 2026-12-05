# web3-tools

Web3 tools for coding agents: EVM and Solana reads, wallets and sends, and Hyperliquid.

It runs in OpenCode, Claude Code, Codex, Grok Build, Antigravity, Hermes Agent
and any other MCP host. The tools need [Node.js](https://nodejs.org/) 24 or
later.

## Install

Install from a release, never from the default branch: only a release tag
carries the built `dist/`. In the commands below, `<version>` is a release's
version (`1.2.3`).

OpenCode takes the package in `opencode.json`:

```json
{
  "plugins": [{ "package": "@craftsamo/web3-tools@<version>" }],
  "permissions": [{ "action": "web3_*", "resource": "*", "effect": "ask" }]
}
```

The other harnesses install it as a plugin:

```sh
# Claude Code
claude plugin marketplace add craft-agent/web3-tools#v<version>
claude plugin install web3-tools@web3-tools

# Codex
codex plugin marketplace add craft-agent/web3-tools --ref v<version>
codex plugin add web3-tools@web3-tools

# Grok Build
grok plugin install craft-agent/web3-tools@v<version> --trust

# Antigravity
agy plugin install https://github.com/craft-agent/web3-tools/tree/v<version>

# Hermes Agent installs a commit: <sha> is the one the release tag names
gh api repos/craft-agent/web3-tools/commits/v<version> --jq .sha
hermes plugins install craft-agent/web3-tools --ref <sha>
hermes plugins enable web3-tools
```

[`docs/install.md`](docs/install.md) covers OpenCode V1, any other MCP host,
and what each harness needs to know after installing.

## Tools and skills

Each toolset comes with a skill that tells an agent how to use its tools;
Hyperliquid comes with two, `web3-hyperliquid` for reading and
`web3-hyperliquid-trading` for its writes, both linked to its toolset;
[`docs/settings.md`](docs/settings.md#skills-and-toolsets) says which skills
each harness registers.

### Wallets (`wallet`)

On by default. Lists the wallets the tools can sign with and their addresses without a request.

| Tool               | What it does                                             | Class |
| ------------------ | -------------------------------------------------------- | ----- |
| `web3_wallet_read` | `list`: wallets and first addresses; `accounts`: a range | read  |

### Grants (`grants`)

Off by default. Delegates bounded writes for jobs where no person can answer;
see [Writes no one is there to approve](docs/permissions.md#writes-no-one-is-there-to-approve).

| Tool                | What it does                                             | Class          |
| ------------------- | -------------------------------------------------------- | -------------- |
| `web3_grant_create` | ask a person to delegate one tool's writes within limits | administrative |
| `web3_grant_read`   | list grants and their use, or read the usage log         | read           |
| `web3_grant_revoke` | remove a grant so no more calls run under it             | overwrite      |

## Documentation

| Document                           | What it covers                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| [Install](docs/install.md)         | every harness's install steps and what to know after installing               |
| [Settings](docs/settings.md)       | the settings, their flags and variables, and where each harness reads them    |
| [Permissions](docs/permissions.md) | which calls each harness asks about, and grants for writes no one can approve |
| [Development](docs/development.md) | adding a tool, declaring its options, and the repository's layout             |
| [Conventions](docs/conventions.md) | how the tools are named and how they behave                                   |
| [Releasing](RELEASING.md)          | how a release is made                                                         |
| [Contributing](CONTRIBUTING.md)    | how to propose a change and get it merged                                     |

## License

[AGPL-3.0 with Commons Clause](LICENSE)

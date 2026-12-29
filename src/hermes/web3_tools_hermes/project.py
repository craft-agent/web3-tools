"""The plugin's identity and constants that differ between tool packages."""

from __future__ import annotations

#: The plugin's name: used as a log prefix, approval rule key prefix and Hermes toolset prefix.
PLUGIN_NAME = "web3-tools"

#: The built command-line name used in error and log messages.
CLI_NAME = "web3-tools-cli"

#: The prefix skills start with: skills named ``<SKILL_PREFIX><topic>`` are registered without it.
SKILL_PREFIX = "web3-"

#: The environment variables that hold a secret: the grant key, the tools' credentials and what goes with a credential,
#: such as its account's ID. A name that ends in ``*`` stands for every variable that starts so. Where one gateway
#: serves several profiles, a tool gets the calling profile's value of each or none. Write SECRET_VARIABLES on one
#: line with double quotes.
SECRET_VARIABLES: list[str] = ["WEB3_TOOLS_GRANT_KEY", "WEB3_TOOLS_WALLET_*", "ALCHEMY_API_KEY", "HELIUS_API_KEY", "ETHERSCAN_API_KEY", "COINGECKO_DEMO_API_KEY"]

#: The emoji each toolset is shown with; empty by default until a project adds its own.
TOOLSET_EMOJI: dict[str, str] = {}

#: The settings the tools themselves read: each snake_case name and a type (``text``, ``boolean``, ``number``,
#: ``list``, ``path`` or ``paths``) or a dict with ``type`` and optional bounds (``integer``, ``min``, ``max``),
#: as in ``src/project.ts``. Write OPTIONS on one line with double quotes. A setting ``a_b`` becomes ``--a-b``.
OPTIONS: dict[str, str | dict[str, object]] = {"state_dir": "path", "sends_per_hour": {"type": "number", "integer": True, "min": 1}}

__all__ = [
    "CLI_NAME",
    "OPTIONS",
    "PLUGIN_NAME",
    "SECRET_VARIABLES",
    "SKILL_PREFIX",
    "TOOLSET_EMOJI",
]

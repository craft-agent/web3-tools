"""Tests of the variables this package names as secrets, where one gateway serves several profiles."""

from __future__ import annotations

import os
import unittest
from unittest import mock

from support import environment
from test_environment import hermes


class PackageSecretsTest(unittest.TestCase):
    def test_a_profile_gets_its_own_wallets_and_none_of_another_profile(self) -> None:
        gateway = {
            "WEB3_TOOLS_GRANT_KEY": "gateway",
            "WEB3_TOOLS_WALLET_DEFAULT": "gateway",
            "WEB3_TOOLS_WALLET_MAIN": "gateway",
            "ALCHEMY_API_KEY": "gateway",
            "WEB3_TOOLS_READ_ONLY": "true",
        }
        profile = {"WEB3_TOOLS_WALLET_MAIN": "caller"}
        with mock.patch.dict(os.environ, gateway, clear=True), hermes(profile, several=True):
            self.assertEqual(environment.child_environment(), {**profile, "WEB3_TOOLS_READ_ONLY": "true"})


if __name__ == "__main__":
    unittest.main()

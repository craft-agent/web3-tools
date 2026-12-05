import type { ToolSpec } from "./core"
import { web3EvmRead } from "./core/evm/read"
import { web3EvmRevoke } from "./core/evm/revoke"
import { web3EvmSend } from "./core/evm/send"
import { web3HyperliquidCancel } from "./core/hyperliquid/cancel"
import { web3HyperliquidDeposit } from "./core/hyperliquid/deposit"
import { web3HyperliquidLeverage } from "./core/hyperliquid/leverage"
import { web3HyperliquidModify } from "./core/hyperliquid/modify"
import { web3HyperliquidMove } from "./core/hyperliquid/move"
import { web3HyperliquidOrder } from "./core/hyperliquid/order"
import { web3HyperliquidRead } from "./core/hyperliquid/read"
import { web3HyperliquidReduce } from "./core/hyperliquid/reduce"
import { web3SolanaRead } from "./core/solana/read"
import { web3SolanaRevoke } from "./core/solana/revoke"
import { web3SolanaSend } from "./core/solana/send"
import { web3WalletRead } from "./core/wallet/read"

/** Every tool spec of the package; entry points register their tools from this list. */
export const ALL_TOOLS: ToolSpec[] = [
  web3EvmRead,
  web3EvmRevoke,
  web3EvmSend,
  web3SolanaRead,
  web3SolanaRevoke,
  web3SolanaSend,
  web3HyperliquidRead,
  web3HyperliquidCancel,
  web3HyperliquidOrder,
  web3HyperliquidReduce,
  web3HyperliquidModify,
  web3HyperliquidLeverage,
  web3HyperliquidMove,
  web3HyperliquidDeposit,
  web3WalletRead,
]

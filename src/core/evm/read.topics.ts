import { itemTopic, parseSignature } from "./abi.signature"

function topicOf(signature: string): string {
  return itemTopic(parseSignature(signature))
}

/** The first topic of each event the log reads look for, as `0x` and 64 hex digits. */
export const EVENT_TOPICS = {
  /** ERC-20's `Transfer`; ERC-721's has the same topic and a fourth, the token id. */
  transfer: topicOf("event Transfer(address indexed from, address indexed to, uint256 value)"),
  transferSingle: topicOf(
    "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  ),
  transferBatch: topicOf(
    "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
  ),
  /** ERC-20's `Approval`; ERC-721's has the same topic and a fourth, the token id. */
  approval: topicOf("event Approval(address indexed owner, address indexed spender, uint256 value)"),
  /** ERC-721's and ERC-1155's. */
  approvalForAll: topicOf("event ApprovalForAll(address indexed owner, address indexed operator, bool approved)"),
  /** Permit2's `Approval`, from `approve`. */
  permit2Approval: topicOf(
    "event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)",
  ),
  /** Permit2's `Permit`, from a signed permit: it sets an allowance as `approve` does. */
  permit2Permit: topicOf(
    "event Permit(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration, uint48 nonce)",
  ),
}

/** An ERC-20 event has this many topics; ERC-721's, which shares its first, has one more. */
export const ERC20_TOPICS = 3

/** ERC-721's `Transfer` and `Approval` have this many topics. */
export const ERC721_TOPICS = 4

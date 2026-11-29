import { addressWord, word } from "./abi"
import { EVENT_TOPICS } from "./read.topics"
import type { FakeLog } from "./testing"

const topicOf = (address: string) => `0x${addressWord(address)}`

/** An ERC-20 `Approval` log: owner and spender are topics, the amount is data. */
export function approvalLog(token: string, owner: string, spender: string, amount: bigint): FakeLog {
  return {
    address: token,
    topics: [EVENT_TOPICS.approval, topicOf(owner), topicOf(spender)],
    data: `0x${word(amount)}`,
  }
}

/** An ERC-721 `Approval` log of one token: it has a fourth topic, the token id. */
export function nftApprovalLog(collection: string, owner: string, approved: string, tokenId: bigint): FakeLog {
  return {
    address: collection,
    topics: [EVENT_TOPICS.approval, topicOf(owner), topicOf(approved), `0x${word(tokenId)}`],
    data: "0x",
  }
}

/** An `ApprovalForAll` log. */
export function approvalForAllLog(collection: string, owner: string, operator: string, approved = true): FakeLog {
  return {
    address: collection,
    topics: [EVENT_TOPICS.approvalForAll, topicOf(owner), topicOf(operator)],
    data: `0x${word(approved ? 1n : 0n)}`,
  }
}

/** A Permit2 `Approval` log (from `approve`), or `Permit` (from a signed permit) when `signed`. */
export function permit2Log(
  permit2: string,
  owner: string,
  token: string,
  spender: string,
  amount: bigint,
  expiration: bigint,
  signed = false,
): FakeLog {
  return {
    address: permit2,
    topics: [
      signed ? EVENT_TOPICS.permit2Permit : EVENT_TOPICS.permit2Approval,
      topicOf(owner),
      topicOf(token),
      topicOf(spender),
    ],
    data: `0x${word(amount)}${word(expiration)}${signed ? word(0n) : ""}`,
  }
}

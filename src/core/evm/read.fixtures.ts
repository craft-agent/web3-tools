import { NATIVE_TRANSFER_LOG_ADDRESS } from "../chains/evm"
import { ETHERSCAN_KEY_VARIABLE } from "../rpc/providers"
import { invoke } from "../tool"
import { addressWord, word } from "./abi"
import { defineEvmRead } from "./read"
import { FakeEvmChain, type FakeLog } from "./testing"
import { FakeServices } from "./testing.services"

/** The call context of the read tests. */
export const CTX = { cwd: process.cwd() }

/** An environment in which every verified source is asked: Etherscan needs its variable set. */
export const ALL_SOURCES_ENV = { [ETHERSCAN_KEY_VARIABLE]: "etherscan-test" }

/** The first topic of each event the logs below are. */
export const TOPICS = {
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  transferSingle: "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62",
  transferBatch: "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb",
  deposit: "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c",
  withdrawal: "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65",
}

const topicOf = (address: string) => `0x${addressWord(address)}`

/** A fake chain and the four fake services behind one `web3_evm_read`, with a `call` of its methods; `env` is the environment its keys are read from. */
export function setupRead(chain = "ethereum", env: Record<string, string> = {}) {
  const fake = new FakeEvmChain(chain)
  const services = new FakeServices()
  const tool = defineEvmRead({ fetch: services.fetch(fake.fetch), env })
  const call = (args: Record<string, unknown>) => invoke(tool, { chain, ...args }, CTX)
  return { fake, services, tool, call }
}

/** An ERC-20 `Transfer` log. */
export function transferLog(token: string, from: string, to: string, amount: bigint): FakeLog {
  return { address: token, topics: [TOPICS.transfer, topicOf(from), topicOf(to)], data: `0x${word(amount)}` }
}

/** A chain's own log of a native transfer (EIP-7708): an ERC-20 `Transfer` from the system address. */
export function nativeTransferLog(from: string, to: string, amount: bigint): FakeLog {
  return transferLog(NATIVE_TRANSFER_LOG_ADDRESS, from, to, amount)
}

/** An ERC-721 `Transfer` log: the token id is a topic. */
export function erc721TransferLog(collection: string, from: string, to: string, tokenId: bigint): FakeLog {
  return {
    address: collection,
    topics: [TOPICS.transfer, topicOf(from), topicOf(to), `0x${word(tokenId)}`],
    data: "0x",
  }
}

/** An ERC-1155 `TransferSingle` log. */
export function transferSingleLog(
  token: string,
  operator: string,
  from: string,
  to: string,
  id: bigint,
  amount: bigint,
): FakeLog {
  return {
    address: token,
    topics: [TOPICS.transferSingle, topicOf(operator), topicOf(from), topicOf(to)],
    data: `0x${word(id)}${word(amount)}`,
  }
}

/** An ERC-1155 `TransferBatch` log. */
export function transferBatchLog(
  token: string,
  operator: string,
  from: string,
  to: string,
  transfers: readonly [bigint, bigint][],
): FakeLog {
  const ids = transfers.map(([id]) => word(id))
  const amounts = transfers.map(([, amount]) => word(amount))
  const idsAt = 2n * 32n
  const amountsAt = idsAt + BigInt((1 + ids.length) * 32)
  return {
    address: token,
    topics: [TOPICS.transferBatch, topicOf(operator), topicOf(from), topicOf(to)],
    data: `0x${word(idsAt)}${word(amountsAt)}${word(BigInt(ids.length))}${ids.join("")}${word(BigInt(amounts.length))}${amounts.join("")}`,
  }
}

/** A WETH-style `Deposit` (`withdrawal` false) or `Withdrawal` log. */
export function wrappedLog(token: string, holder: string, amount: bigint, withdrawal = false): FakeLog {
  return {
    address: token,
    topics: [withdrawal ? TOPICS.withdrawal : TOPICS.deposit, topicOf(holder)],
    data: `0x${word(amount)}`,
  }
}

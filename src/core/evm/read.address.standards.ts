import type { z } from "zod"
import type { EvmChain } from "../chains/evm"
import type { JsonRpcClient } from "../rpc/client"
import { bytesOfHex, readWord, WORD_BYTES } from "./abi"
import type { PinnedBlock } from "./block"
import { readMany, type CallResult } from "./multicall"
import type { ADDRESS_STANDARDS, addressSchema } from "./read.address.schema"
import { INTERFACE_IDS } from "./reads.nft"
import { balanceOfCall, DECIMALS_CALL, supportsInterfaceCall, TOTAL_SUPPLY_CALL } from "./views"

/** The standards of a contract, each with what it answered. */
export type AddressStandards = NonNullable<z.output<typeof addressSchema>["standards"]>

const ZERO_ADDRESS = `0x${"0".repeat(40)}`

/** The word a call answered, or `undefined` for a revert and for an answer that is not at least a word. */
export function wordOf(result: CallResult | undefined): bigint | undefined {
  const bytes = result?.ok ? bytesOfHex(result.data) : undefined
  return bytes && bytes.length >= WORD_BYTES ? readWord(bytes, 0) : undefined
}

function declares(standard: (typeof ADDRESS_STANDARDS)[number], id: string, answer: bigint | undefined) {
  return answer === 1n ? [{ standard, evidence: [`supportsInterface(0x${id}) answered true`] }] : []
}

/**
 * The token standards the contract at `address` follows at `block`, from one batch of reads at that block
 * (`readMany`): ERC-721 and ERC-1155 by ERC-165's `supportsInterface`, and ERC-20 when `decimals()`,
 * `totalSupply()` and `balanceOf(address(0))` all answer a word, since ERC-20 has no interface id. A call that
 * reverts or answers less than a word is "no" for that standard; a read that cannot be made fails the call.
 */
export async function readStandards(
  client: JsonRpcClient,
  chain: EvmChain,
  address: string,
  block: PinnedBlock,
): Promise<AddressStandards> {
  const calls = [
    supportsInterfaceCall(INTERFACE_IDS.erc721),
    supportsInterfaceCall(INTERFACE_IDS.erc1155),
    DECIMALS_CALL,
    TOTAL_SUPPLY_CALL,
    balanceOfCall(ZERO_ADDRESS),
  ].map((data) => ({ to: address, data }))
  const [erc721, erc1155, decimals, supply, balance] = (await readMany(client, chain, calls, block.tag)).map(wordOf)
  const isErc20 = decimals !== undefined && supply !== undefined && balance !== undefined
  return [
    ...declares("erc721", INTERFACE_IDS.erc721, erc721),
    ...declares("erc1155", INTERFACE_IDS.erc1155, erc1155),
    ...(isErc20
      ? [
          {
            standard: "erc20" as const,
            evidence: [
              `decimals() answered ${decimals}`,
              "totalSupply() answered a word",
              "balanceOf(address(0)) answered a word",
            ],
          },
        ]
      : []),
  ]
}

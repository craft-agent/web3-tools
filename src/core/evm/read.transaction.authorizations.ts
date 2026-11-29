import type { z } from "zod"
import { authorization } from "micro-eth-signer"
import { AUTHORIZATION_WARNING } from "./read.decode"
import type { transactionSchema } from "./read.transaction.schema"
import type { NodeAuthorization } from "./read.transaction.node"

type AuthorizationEntry = NonNullable<z.output<typeof transactionSchema>["authorizations"]>[number]

/** Who signed `item`, or `null` when its signature does not recover to a signer (an invalid one is no signer). */
function signerOf(item: NodeAuthorization): string | null {
  try {
    return authorization.getAuthority({
      chainId: item.chainId,
      address: item.address,
      nonce: item.nonce,
      yParity: item.yParity,
      r: item.r,
      s: item.s,
    })
  } catch {
    return null
  }
}

/**
 * The delegations of an EIP-7702 transaction: the chain each is for (0 means any), the address whose code the signer's
 * account would run, the signer's nonce and, when the signature recovers, the signer. The signatures are read to
 * recover the signer and are never returned. Each carries the warning `decode` gives.
 */
export function authorizationEntries(items: readonly NodeAuthorization[]): AuthorizationEntry[] {
  return items.map((item) => ({
    chain_id: item.chainId.toString(),
    delegate: item.address,
    nonce: item.nonce.toString(),
    warning: AUTHORIZATION_WARNING,
    signer: signerOf(item),
  }))
}

import { ToolError } from "../errors"
import type { ToolRuntime } from "../runtime"
import { checkKeyFits } from "./accounts"
import { evmAddress, evmSecretsOf, phraseSeed } from "./derive"
import { holding } from "./holding"
import { readWalletKey } from "./source"

/** The account that signs: wallet `label`, its index in a seed phrase (`null` for a lone key) and the address it must open. */
export type Sender = { label: string; index: number | null; address: string }

/** The 32-byte secret of account `index` of `phrase`; the seed is zeroed. */
function phraseSecret(phrase: string, index: number): Uint8Array {
  const seed = phraseSeed(phrase)
  try {
    const [secret] = evmSecretsOf(seed, [index])
    return secret
  } finally {
    seed.fill(0)
  }
}

/** Runs `work` on `secret` and the address it opens, which must be `sender.address`. */
function opening<T>(secret: Uint8Array, sender: Sender, work: (secret: Uint8Array, address: string) => T): T {
  const address = evmAddress(secret)
  if (address.toLowerCase() !== sender.address.toLowerCase()) {
    throw new ToolError("stale", `Wallet "${sender.label}" no longer opens ${sender.address}; nothing was signed.`)
  }
  return work(secret, address)
}

/**
 * Reads the key of `sender`'s wallet and runs `work` on the 32-byte secret of
 * the account it names (account `index` of a seed phrase, 0 when `null`, or
 * the lone EVM key) and the EIP-55 address that secret opens. A key of another
 * family, or an account other than #0 of a lone key, is `invalid_argument`; an
 * address other than `sender.address` is `stale`, and `work` does not run.
 *
 * Every copy of the secret is zeroed after `work`, which must not keep it. An
 * error `work` raises other than a refusal is replaced by a fixed message, since
 * it may hold the secret.
 */
export async function withEvmSecret<T>(
  sender: Sender,
  runtime: ToolRuntime,
  stateDir: string,
  work: (secret: Uint8Array, address: string) => T,
): Promise<T> {
  const { key } = await readWalletKey(sender.label, runtime, stateDir)
  checkKeyFits(key, sender.label, "evm", sender.index)
  return holding(key, sender.label, "signing for", ({ phrase, secret }) => {
    if (phrase !== undefined) {
      const derived = phraseSecret(phrase, sender.index ?? 0)
      try {
        return opening(derived, sender, work)
      } finally {
        derived.fill(0)
      }
    }
    if (secret === undefined) {
      throw new ToolError("internal_error", `Wallet "${sender.label}" holds no key material.`)
    }
    return opening(secret, sender, work)
  })
}

/** Refuses, as `internal_error`, a signature that recovers `recovered` rather than `address`. */
export function checkRecovered(sender: Sender, recovered: string, address: string): void {
  if (recovered.toLowerCase() !== address.toLowerCase()) {
    throw new ToolError("internal_error", `The signature for wallet "${sender.label}" does not recover its address.`)
  }
}

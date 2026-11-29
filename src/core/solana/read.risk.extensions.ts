import { z } from "zod"
import type { EpochRead } from "./read.risk.epoch"
import { feePowers, TRANSFER_FEE_CONFIG, transferFeeSchema } from "./read.risk.fee"
import type { HookProgram } from "./read.risk.hook"
import { power, ROLES, type Power, type RoleHolder } from "./read.risk.power"
import { authority } from "./read.risk.states"
import { MAX_EXTENSIONS } from "./read.token.schema"
import { boundedValue, cutChars, type Cut } from "./read.text"
import type { TokenExtension } from "./reads.token"

/** What the Token-2022 extensions of a mint say: findings, the roles they name, and what could not be told. */
export type ExtensionReading = { powers: Power[]; holders: RoleHolder[]; unknowns: string[]; cuts: Cut[] }

type Output = ExtensionReading & { confidential: string[] }

/** What was read besides the extension's own state: the transfer hook's program, and the cluster's epoch. */
export type Reads = { hook: HookProgram | null; epoch: EpochRead | null }

type Handler = (extension: TokenExtension, out: Output, reads: Reads) => void

/** The prefix of the names of the confidential transfer extensions. */
const CONFIDENTIAL_PREFIX = "confidential"

const TRANSFER_HOOK = "transferHook"

const SHOWN_AMOUNT_CHANGES = "the amount shown changes with a rate or multiplier that can be set"

const hookSchema = z.object({ authority, programId: authority })

/** Wraps a handler of the state `schema` describes: a state of another shape is named in the unknowns instead. */
function parsed<T>(schema: z.ZodType<T>, build: (state: T, out: Output, reads: Reads) => void): Handler {
  return (extension, out, reads) => {
    const state = schema.safeParse(extension.state)
    if (state.success) build(state.data, out, reads)
    else
      out.unknowns.push(
        `the ${cutChars(extension.name, "extension", out.cuts)} extension has a state this read cannot read`,
      )
  }
}

const HANDLERS = new Map<string, Handler>([
  [
    TRANSFER_FEE_CONFIG,
    parsed(transferFeeSchema, (state, out, { epoch }) => {
      out.holders.push(
        { role: ROLES.transferFeeAuthority, address: state.transferFeeConfigAuthority },
        { role: ROLES.withdrawWithheldAuthority, address: state.withdrawWithheldAuthority },
      )
      out.powers.push(...feePowers(state, epoch))
    }),
  ],
  [
    "permanentDelegate",
    parsed(z.object({ delegate: authority }), ({ delegate }, out) => {
      out.holders.push({ role: ROLES.permanentDelegate, address: delegate })
      if (delegate === null) return
      const finding = "one address can move or burn any holder's tokens"
      out.powers.push(power("high", "funds", finding, { permanent_delegate: delegate }, [ROLES.permanentDelegate]))
    }),
  ],
  [
    TRANSFER_HOOK,
    parsed(hookSchema, (state, out, { hook }) => {
      out.holders.push({ role: ROLES.transferHookAuthority, address: state.authority })
      const roles = [ROLES.transferHookAuthority]
      if (state.programId !== null) {
        const finding = "every transfer runs another program, which can block it"
        const evidence = { program: state.programId, ...hook?.evidence, transfer_hook_authority: state.authority }
        out.powers.push(power("high", "trading", finding, evidence, roles))
      } else if (state.authority !== null) {
        const evidence = { transfer_hook_authority: state.authority }
        out.powers.push(power("medium", "trading", "a transfer hook can be added", evidence, roles))
      }
    }),
  ],
  [
    "defaultAccountState",
    parsed(z.object({ accountState: z.string() }), ({ accountState }, out) => {
      if (accountState !== "frozen") return
      const finding = "new token accounts start frozen"
      out.powers.push(power("high", "blocklist", finding, { account_state: accountState }, [ROLES.freezeAuthority]))
    }),
  ],
  [
    "nonTransferable",
    (_extension, out) => {
      out.powers.push(power("high", "trading", "the token cannot be transferred", { extension: "nonTransferable" }))
    },
  ],
  [
    "pausableConfig",
    parsed(z.object({ authority, paused: z.boolean() }), (state, out) => {
      out.holders.push({ role: ROLES.pauseAuthority, address: state.authority })
      const evidence = { paused: state.paused, pause_authority: state.authority }
      const roles = [ROLES.pauseAuthority]
      if (state.paused) out.powers.push(power("high", "pause", "transfers are paused now", evidence, roles))
      else if (state.authority !== null)
        out.powers.push(power("high", "pause", "transfers can be paused", evidence, roles))
    }),
  ],
  [
    "mintCloseAuthority",
    parsed(z.object({ closeAuthority: authority }), ({ closeAuthority }, out) => {
      out.holders.push({ role: ROLES.closeAuthority, address: closeAuthority })
      if (closeAuthority === null) return
      const evidence = { close_authority: closeAuthority }
      out.powers.push(power("medium", "supply", "the mint can be closed", evidence, [ROLES.closeAuthority]))
    }),
  ],
  [
    "interestBearingConfig",
    parsed(z.object({ rateAuthority: authority, currentRate: z.unknown() }), (state, out) => {
      out.holders.push({ role: ROLES.rateAuthority, address: state.rateAuthority })
      const evidence = {
        rate_authority: state.rateAuthority,
        current_rate: boundedValue(state.currentRate ?? null, "interestBearingConfig.currentRate", out.cuts),
      }
      out.powers.push(power("medium", "supply", SHOWN_AMOUNT_CHANGES, evidence, [ROLES.rateAuthority]))
    }),
  ],
  [
    "scaledUiAmountConfig",
    parsed(z.object({ authority, multiplier: z.unknown(), newMultiplier: z.unknown() }), (state, out) => {
      out.holders.push({ role: ROLES.scaledUiAmountAuthority, address: state.authority })
      const evidence = {
        scaled_ui_amount_authority: state.authority,
        multiplier: boundedValue(state.multiplier ?? null, "scaledUiAmountConfig.multiplier", out.cuts),
        new_multiplier: boundedValue(state.newMultiplier ?? null, "scaledUiAmountConfig.newMultiplier", out.cuts),
      }
      out.powers.push(power("medium", "supply", SHOWN_AMOUNT_CHANGES, evidence, [ROLES.scaledUiAmountAuthority]))
    }),
  ],
  [
    "metadataPointer",
    parsed(z.object({ authority, metadataAddress: authority }), (state, out) => {
      out.holders.push({ role: ROLES.metadataPointerAuthority, address: state.authority })
      if (state.authority === null) return
      const evidence = { metadata_pointer_authority: state.authority, metadata_address: state.metadataAddress }
      const finding = "the account its metadata is read from can be changed"
      out.powers.push(power("low", "metadata", finding, evidence, [ROLES.metadataPointerAuthority]))
    }),
  ],
  [
    "tokenMetadata",
    parsed(z.object({ updateAuthority: authority }), ({ updateAuthority }, out) => {
      out.holders.push({ role: ROLES.tokenMetadataUpdateAuthority, address: updateAuthority })
      if (updateAuthority === null) return
      const evidence = { source: "token_2022", update_authority: updateAuthority }
      const finding = "its name, symbol and image can be changed"
      out.powers.push(power("low", "metadata", finding, evidence, [ROLES.tokenMetadataUpdateAuthority]))
    }),
  ],
])

function otherExtension({ name, state }: TokenExtension, out: Output): void {
  const label = cutChars(name, "extension", out.cuts)
  const evidence = { extension: label, state: boundedValue(state, `extensions.${label}.state`, out.cuts) }
  out.powers.push(power("info", "code", `${label} is on`, evidence))
}

/** The program a mint's transfer hook runs, `null` when it has no hook or none is set. */
export function hookProgramOf(extensions: readonly TokenExtension[]): string | null {
  const state = hookSchema.safeParse(extensions.find(({ name }) => name === TRANSFER_HOOK)?.state)
  return state.success ? state.data.programId : null
}

/**
 * What the extensions of a Token-2022 mint (at most 30, the rest counted) allow, as findings with their parsed state
 * as evidence, and the roles they name: a transfer fee in force or scheduled (high, by `reads.epoch`; see `feePowers`)
 * or one that can be turned on (medium); a permanent delegate, a transfer hook with a program (with `reads.hook`, what
 * was read of that program), new accounts that start frozen, a token that cannot be transferred, a pause (all high); a
 * mint that can be closed, an amount shown by a rate or multiplier (medium); confidential transfers and metadata that
 * can change (low); and any other extension as an info finding that names it. An extension whose state is not what the
 * node writes is an unknown.
 */
export function extensionPowers(extensions: readonly TokenExtension[], reads: Reads): ExtensionReading {
  const out: Output = { powers: [], holders: [], unknowns: [], cuts: [], confidential: [] }
  for (const extension of extensions.slice(0, MAX_EXTENSIONS)) {
    const handler = HANDLERS.get(extension.name)
    if (handler !== undefined) handler(extension, out, reads)
    else if (extension.name.startsWith(CONFIDENTIAL_PREFIX))
      out.confidential.push(cutChars(extension.name, "extension", out.cuts))
    else otherExtension(extension, out)
  }
  if (out.confidential.length > 0) {
    out.powers.push(power("low", "trading", "balances and amounts can be hidden", { extensions: out.confidential }))
  }
  const omitted = extensions.length - MAX_EXTENSIONS
  if (omitted > 0) out.unknowns.push(`${omitted} more extensions were not looked at (at most ${MAX_EXTENSIONS} are)`)
  return { powers: out.powers, holders: out.holders, unknowns: out.unknowns, cuts: out.cuts }
}

import { z } from "zod"
import type { EpochRead } from "./read.risk.epoch"
import { power, ROLES, type Power } from "./read.risk.power"
import { amount, authority } from "./read.risk.states"

const feeSettingSchema = z.object({
  epoch: amount.optional(),
  transferFeeBasisPoints: amount,
  maximumFee: amount,
})

/** The state of a `transferFeeConfig` extension as the node parses it. */
export const transferFeeSchema = z.object({
  transferFeeConfigAuthority: authority,
  withdrawWithheldAuthority: authority,
  olderTransferFee: feeSettingSchema.optional(),
  newerTransferFee: feeSettingSchema.optional(),
})

type FeeSetting = z.output<typeof feeSettingSchema>

type TransferFeeState = z.output<typeof transferFeeSchema>

/** The name of the Token-2022 extension that holds a mint's transfer fee. */
export const TRANSFER_FEE_CONFIG = "transferFeeConfig"

const FEE_ROLES = [ROLES.transferFeeAuthority, ROLES.withdrawWithheldAuthority]

function charges(setting: FeeSetting | undefined): setting is FeeSetting {
  return setting !== undefined && setting.transferFeeBasisPoints > 0n && setting.maximumFee > 0n
}

function shown(setting: FeeSetting | undefined) {
  if (setting === undefined) return null
  return {
    epoch: setting.epoch?.toString() ?? null,
    basis_points: Number(setting.transferFeeBasisPoints),
    maximum_fee: setting.maximumFee.toString(),
  }
}

function sameFee(a: FeeSetting, b: FeeSetting | undefined): boolean {
  return b !== undefined && a.transferFeeBasisPoints === b.transferFeeBasisPoints && a.maximumFee === b.maximumFee
}

/**
 * The fee findings when the epoch is not known: a fee in either setting is high at medium confidence, since which of
 * the two is in force depends on the epoch.
 */
function eitherSettingPowers(state: TransferFeeState): Power[] {
  const settings = {
    older_transfer_fee: shown(state.olderTransferFee),
    newer_transfer_fee: shown(state.newerTransferFee),
  }
  const charging = [state.newerTransferFee, state.olderTransferFee].find(charges)
  if (charging !== undefined) {
    const evidence = {
      basis_points: Number(charging.transferFeeBasisPoints),
      maximum_fee: charging.maximumFee.toString(),
      ...settings,
    }
    const finding = "a fee is taken from transfers, now or from a later epoch"
    return [power("high", "fees", finding, evidence, FEE_ROLES, "medium")]
  }
  if (state.transferFeeConfigAuthority === null) return []
  const evidence = { ...settings, transfer_fee_authority: state.transferFeeConfigAuthority }
  return [power("medium", "fees", "a transfer fee can be turned on", evidence, FEE_ROLES)]
}

/**
 * What a `transferFeeConfig` says of the fee, given the cluster's epoch: the fee in force is the newer setting from its
 * epoch on and the older one before it; a newer setting that differs and starts at a later epoch is scheduled. A fee in
 * force above 0 is high ("a fee is taken from every transfer", with its basis points, maximum and epoch); none in force
 * but a scheduled one above 0 is high ("a transfer fee starts at a later epoch"); neither, with an authority that can
 * set one, is medium. A fee that is above 0 needs both its basis points and its maximum above 0. Without the epoch
 * (`epoch` failed or `null`) either setting counts, at medium confidence.
 */
export function feePowers(state: TransferFeeState, epoch: EpochRead | null): Power[] {
  if (epoch === null || !("epoch" in epoch)) return eitherSettingPowers(state)
  const { older, newer } = { older: state.olderTransferFee, newer: state.newerTransferFee }
  const newerInForce = newer !== undefined && epoch.epoch >= (newer.epoch ?? 0n)
  const inForce = newerInForce ? newer : older
  const scheduled = !newerInForce && newer !== undefined && !sameFee(newer, older) ? newer : undefined
  const base = { current_epoch: epoch.epoch.toString(), scheduled_transfer_fee: shown(scheduled) }
  if (charges(inForce)) {
    const evidence = { ...shown(inForce), ...base }
    return [power("high", "fees", "a fee is taken from every transfer", evidence, FEE_ROLES)]
  }
  if (charges(scheduled)) {
    const evidence = { ...shown(scheduled), ...base, transfer_fee_in_force: shown(inForce) }
    return [power("high", "fees", "a transfer fee starts at a later epoch", evidence, FEE_ROLES)]
  }
  if (state.transferFeeConfigAuthority === null) return []
  const evidence = {
    ...base,
    transfer_fee_in_force: shown(inForce),
    transfer_fee_authority: state.transferFeeConfigAuthority,
  }
  return [power("medium", "fees", "a transfer fee can be turned on", evidence, FEE_ROLES)]
}

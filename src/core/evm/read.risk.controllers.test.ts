import { beforeEach, describe, expect, test } from "bun:test"
import { HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_ADMIN_SLOT, EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { addStatic } from "./read.contract.fixtures"
import {
  addressOf,
  answerOf,
  getter,
  OTHER_CONTRACT,
  type Outages,
  safeAnswers,
  SAFE,
  setupRisk,
  TIMELOCK,
  TOKEN_ANSWERS,
  TOKEN_GETTERS,
  write,
} from "./read.risk.fixtures"
import type { Controller } from "./read.risk.schema"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const ZERO = addressOf(0)
const DELEGATED = addressOf(0xde1e)
const UNREADABLE = addressOf(0xdead)

const ROLES = ["owner", "pendingOwner", "minter", "guardian", "pauser", "governor", "rescuer"]

beforeEach(resetVerifiedCache)

/** A token whose roles are held by one of each kind of holder, over a node with the `outages` given. */
function governed(outages: Outages = {}) {
  const rig = setupRisk(outages)
  const holders: Record<string, string> = {
    owner: ZERO,
    pendingOwner: HARDHAT_ADDRESS_0,
    minter: DELEGATED,
    guardian: SAFE,
    pauser: TIMELOCK,
    governor: OTHER_CONTRACT,
    rescuer: UNREADABLE,
  }
  addStatic(rig.fake, TOKEN_ADDRESS, {
    ...TOKEN_ANSWERS,
    ...Object.fromEntries(ROLES.map((role) => [`${role}()`, answerOf(holders[role] as string)])),
  })
  rig.fake
    .setCode(DELEGATED, `0xef0100${HARDHAT_ADDRESS_1.slice(2).toLowerCase()}`)
    .addContract(OTHER_CONTRACT)
    .addContract(UNREADABLE)
  addStatic(rig.fake, SAFE, safeAnswers(2, [HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, HOLDER_ADDRESS]))
  addStatic(rig.fake, TIMELOCK, { "getMinDelay()": answerOf(172_800n) })
  rig.services.sourcify.add(1, TOKEN_ADDRESS, {
    abi: [...TOKEN_GETTERS, ...ROLES.map((role) => getter(role)), write("mint", ["address", "uint256"])],
  })
  return rig
}

const byRole = (controllers: Controller[]) => Object.fromEntries(controllers.map((entry) => [entry.role, entry]))

describe("risk: controllers", () => {
  test("each role holder is classified at the one block: nobody, a key, a delegated account, a Safe, a timelock, a contract", async () => {
    const { fake, risk } = governed({ failCodeOf: [UNREADABLE] })

    const result = await risk({ block: 90 })

    expect(byRole(result.controllers)).toEqual({
      owner: { role: "owner", address: ZERO, kind: "nobody" },
      pendingOwner: { role: "pendingOwner", address: HARDHAT_ADDRESS_0, kind: "key" },
      minter: { role: "minter", address: DELEGATED, kind: "delegated_account" },
      guardian: {
        role: "guardian",
        address: SAFE,
        kind: "multisig",
        threshold: 2,
        owners: [HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, HOLDER_ADDRESS],
        owners_omitted: 0,
      },
      pauser: { role: "pauser", address: TIMELOCK, kind: "timelock", delay_seconds: 172_800 },
      governor: { role: "governor", address: OTHER_CONTRACT, kind: "contract" },
      rescuer: { role: "rescuer", address: UNREADABLE, kind: "unread" },
    })
    expect(result.controllers_omitted).toBe(0)
    expect(result.unknowns).toContainEqual(expect.stringContaining(`what ${UNREADABLE} is: its code was not read`))
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("contracts whose probes fail are unread, and named; keys are still told", async () => {
    // The state batch is the first eth_call, the contracts' probes the second.
    const { risk } = governed({ failCalls: [2] })
    const result = await risk()
    const roles = byRole(result.controllers)
    expect([roles.guardian?.kind, roles.pauser?.kind, roles.governor?.kind, roles.rescuer?.kind]).toEqual([
      "unread",
      "unread",
      "unread",
      "unread",
    ])
    expect([roles.owner?.kind, roles.pendingOwner?.kind, roles.minter?.kind]).toEqual([
      "nobody",
      "key",
      "delegated_account",
    ])
    expect(result.unknowns).toContainEqual(
      expect.stringMatching(/^whether .* are multisigs or timelocks \(upstream_error/),
    )
  })

  test("a Safe lists at most 10 owners and counts the rest; one that needs a single signature is a single key", async () => {
    const { fake, risk } = governed()
    const owners = Array.from({ length: 12 }, (_, index) => addressOf(0x100 + index))
    addStatic(fake, SAFE, safeAnswers(1, owners))
    const result = await risk()
    expect(byRole(result.controllers).guardian).toMatchObject({
      kind: "multisig",
      threshold: 1,
      owners: owners.slice(0, 10),
      owners_omitted: 2,
    })
    const single = result.findings.filter(({ finding }) => finding === "a single key controls powers above")
    expect(single.map(({ evidence }) => evidence.address).sort()).toEqual([DELEGATED, HARDHAT_ADDRESS_0, SAFE].sort())
    expect(single.find(({ evidence }) => evidence.address === SAFE)?.evidence).toMatchObject({
      kind: "multisig",
      threshold: 1,
      roles: ["guardian"],
      areas: ["mint"],
    })
  })

  test("a Safe that needs two signatures, a timelock and a contract are not single keys", async () => {
    const { risk } = governed()
    const result = await risk()
    const single = result.findings.filter(({ finding }) => finding === "a single key controls powers above")
    expect(single.map(({ evidence }) => [evidence.address, evidence.kind, evidence.roles])).toEqual([
      [DELEGATED, "delegated_account", ["minter"]],
      [HARDHAT_ADDRESS_0, "key", ["pendingOwner"]],
    ])
  })

  test("at most 8 role holders are classified, the roles first, and the rest are counted", async () => {
    const { fake, services, risk } = setupRisk()
    const names = Array.from({ length: 10 }, (_, index) => `manager${String(index).padStart(2, "0")}`)
    addStatic(fake, TOKEN_ADDRESS, {
      ...TOKEN_ANSWERS,
      ...Object.fromEntries(names.map((name, index) => [`${name}()`, answerOf(addressOf(0x200 + index))])),
    })
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_GETTERS, ...names.map((name) => getter(name))] })
    const result = await risk()
    expect(result.controllers.map(({ role }) => role)).toEqual(names.slice(0, 8))
    expect(result.controllers_omitted).toBe(2)
    expect(result.unknowns).toContainEqual("what the 2 role holders past the first 8 are")
  })

  test("renounced ownership is info, and says when the proxy's admin can still change the code", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, { ...TOKEN_ANSWERS, "owner()": answerOf(ZERO) })
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_GETTERS, getter("owner")] })
    const plain = await risk()
    expect(plain.findings).toEqual([
      {
        severity: "info",
        area: "control",
        finding: "ownership is renounced: functions only the owner may call can no longer run",
        evidence: { roles: ["owner"] },
        confidence: "high",
      },
    ])
    expect(plain.controllers).toEqual([{ role: "owner", address: ZERO, kind: "nobody" }])

    fake
      .addContract(IMPLEMENTATION_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .setStorage(TOKEN_ADDRESS, EIP1967_ADMIN_SLOT, BigInt(HARDHAT_ADDRESS_0))
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: [...TOKEN_GETTERS, getter("owner")] })
    const proxied = await risk()
    expect(proxied.findings.find(({ finding }) => finding.startsWith("ownership is renounced"))?.evidence).toEqual({
      roles: ["owner"],
      admin_can_still_change_code: true,
      admin: HARDHAT_ADDRESS_0,
      admin_kind: "key",
    })
  })
})

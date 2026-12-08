import { beforeEach, describe, expect, test } from "bun:test"
import { HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { approvalLog } from "./read.allowances.fixtures"
import { abiFunction } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV, setupRead } from "./read.fixtures"

const UNASKED = " on Sourcify, and Etherscan was not asked (no ETHERSCAN_API_KEY)"

beforeEach(resetVerifiedCache)

/** A read of `method` on a contract no source holds, without Etherscan's key unless `env` has it. */
function setup(method: string, env: Record<string, string> = {}) {
  const rig = setupRead("ethereum", env)
  rig.fake.addContract(TOKEN_ADDRESS)
  const read = async (args: Record<string, unknown> = {}) =>
    (await rig.call({ method, address: TOKEN_ADDRESS, ...args })) as Record<string, any>
  return { ...rig, read }
}

describe("a source that was not asked is named, never read as 'not verified'", () => {
  test("contract: not_read says where it looked and that Etherscan was not asked", async () => {
    const { contract } = await setup("contract").read()
    expect(contract.not_read[0]).toBe(`abi of the contract: it is not verified${UNASKED}`)

    const asked = await setup("contract", ALL_SOURCES_ENV).read()
    expect(asked.contract.not_read[0]).toBe("abi of the contract: it is not verified")
  })

  test("contract: an implementation Sourcify lacks behind a verified proxy says the same", async () => {
    const { fake, services, read } = setup("contract")
    fake
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [abiFunction("upgradeTo", ["address"], [], "nonpayable")] })

    expect((await read()).contract.not_read).toEqual([
      `abi of the implementation ${IMPLEMENTATION_ADDRESS}: it is not verified${UNASKED}`,
    ])
  })

  test("storage: the note for a missing layout says so, and so does the refusal of a variable name", async () => {
    const { read } = setup("storage")
    const note = `the contract is not verified${UNASKED}, so it has no storage layout`
    expect((await read()).storage.note).toBe(note)
    await expect(read({ slot: "owner" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining(note),
    })
  })

  test("call: a bare name that cannot be looked up says which source was not asked", async () => {
    const { read } = setup("call")
    await expect(read({ function: "owner" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: `Cannot look up "owner": the contract has no verified ABI${UNASKED}. Pass \`function\` as a signature to call one.`,
    })
    await expect(setup("call", ALL_SOURCES_ENV).read({ function: "owner" })).rejects.toMatchObject({
      message: 'Cannot look up "owner": the contract has no verified ABI. Pass `function` as a signature to call one.',
    })
  })

  test("allowances: spenders whose name no asked source gave are counted with the source not asked", async () => {
    const run = async (env: Record<string, string>) => {
      const { fake, call } = setupRead("ethereum", env)
      fake.addErc20(TOKEN_ADDRESS, { allowances: { [HOLDER_ADDRESS]: { [IMPLEMENTATION_ADDRESS]: 1n } } })
      fake.addLog(50, approvalLog(TOKEN_ADDRESS, HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, 1n))
      return (await call({ method: "allowances", owner: HOLDER_ADDRESS })).allowances!
    }
    const line = `verified names of 1 spenders: not verified${UNASKED}`

    const unasked = await run({})
    expect(unasked.token_approvals[0]?.spender.verified_name).toBeNull()
    expect(unasked.not_read).toContain(line)
    expect((await run(ALL_SOURCES_ENV)).not_read.filter((entry) => entry.startsWith("verified names"))).toEqual([])
  })
})

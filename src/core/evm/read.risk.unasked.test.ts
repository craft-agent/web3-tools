import { beforeEach, describe, expect, test } from "bun:test"
import { IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { addStatic, dispatcherCode } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV } from "./read.fixtures"
import { setupRisk, TOKEN_ANSWERS, TOKEN_GETTERS } from "./read.risk.fixtures"
import { selectorOf } from "./testing.contracts"

const MINT = selectorOf("mint(address,uint256)")
const UNASKED = " on Sourcify, and Etherscan was not asked (no ETHERSCAN_API_KEY)"
const UNASKED_EVIDENCE = {
  verified: false,
  checked: ["sourcify"],
  unchecked: [{ source: "etherscan", reason: "no ETHERSCAN_API_KEY" }],
}

beforeEach(resetVerifiedCache)

/** A token no source holds, read without Etherscan's key unless `env` has it. */
function unverifiedToken(env: Record<string, string> = {}) {
  const rig = setupRisk({}, env)
  addStatic(rig.fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
  rig.fake.setCode(TOKEN_ADDRESS, dispatcherCode(MINT))
  rig.services.signatures.add(`0x${MINT}`, "mint(address,uint256)")
  return rig
}

describe("risk: code no asked source verified, while a source was not asked", () => {
  test("the code finding stays high, at medium confidence, and names the source not asked", async () => {
    const { findings, unknowns } = await unverifiedToken().risk()

    expect(findings[0]).toEqual({
      severity: "high",
      area: "code",
      finding: `the code that runs is not verified${UNASKED}: what it can do is guessed from its selectors`,
      evidence: UNASKED_EVIDENCE,
      confidence: "medium",
    })
    expect(unknowns).toContain(`the contract is not verified${UNASKED}`)
  })

  test("with every source asked the finding is the plain one at high confidence, and no unknown is added", async () => {
    const { findings, unknowns } = await unverifiedToken(ALL_SOURCES_ENV).risk()

    expect(findings[0]).toMatchObject({
      finding: "the code that runs is not verified: what it can do is guessed from its selectors",
      evidence: { verified: false },
      confidence: "high",
    })
    expect(unknowns.filter((line) => line.includes("not verified"))).toEqual([])
  })

  test("a contract Etherscan verified is not a code finding once its key is set", async () => {
    const rig = unverifiedToken(ALL_SOURCES_ENV)
    rig.services.etherscan.add(1, TOKEN_ADDRESS, { abi: TOKEN_GETTERS })

    const { findings, verified } = await rig.risk()
    expect(verified.contract).toMatchObject({ status: "verified", source: "etherscan" })
    expect(findings.filter(({ area }) => area === "code")).toEqual([])
  })

  test("an implementation Sourcify lacks behind a verified proxy is an unknown that names the source not asked", async () => {
    const rig = setupRisk()
    addStatic(rig.fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    rig.fake
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .addContract(IMPLEMENTATION_ADDRESS)
    rig.services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_GETTERS })

    const { findings, unknowns } = await rig.risk()
    expect(findings.filter(({ area }) => area === "code")).toEqual([])
    expect(unknowns).toContain(
      `the implementation ${IMPLEMENTATION_ADDRESS} is not verified${UNASKED}: its functions are not listed`,
    )
  })
})

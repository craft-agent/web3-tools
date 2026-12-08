import { beforeEach, describe, expect, test } from "bun:test"
import { formatAmount } from "../amount"
import { HOLDER_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { addStatic, dispatcherCode } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV } from "./read.fixtures"
import {
  answerOf,
  getter,
  safeAnswers,
  setupRisk,
  TIMELOCK,
  TOKEN_ANSWERS,
  TOKEN_GETTERS,
  write,
  BEACON,
  SAFE,
} from "./read.risk.fixtures"
import { selectorOf } from "./testing.contracts"
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  ZOS_ADMIN_SLOT,
  ZOS_IMPLEMENTATION_SLOT,
} from "./proxy"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const MINT = selectorOf("mint(address,uint256)")

const HOLDERS_UNKNOWN = "how concentrated the holders are (an EVM node lists no holders)"
const TRADE_UNKNOWN = "whether it can be sold and what a trade costs (no trade is simulated)"

beforeEach(resetVerifiedCache)

describe("risk: the code", () => {
  test("unverified code is a high finding, its named powers are guesses, and what a node cannot say is unknown", async () => {
    const { fake, services, risk } = setupRisk({}, ALL_SOURCES_ENV)
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    fake.setCode(TOKEN_ADDRESS, dispatcherCode(MINT, "12345678"))
    services.signatures.add(`0x${MINT}`, "mint(address,uint256)")

    const result = await risk({ block: 90 })

    expect(result).toMatchObject({
      chain: "ethereum",
      token: TOKEN_ADDRESS,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      name: "Tkn",
      symbol: "TKN",
      decimals: 18,
      verified: { contract: { status: "unverified" }, implementation: null },
      proxy: null,
      controllers: [],
      controllers_omitted: 0,
      explorer: `https://etherscan.io/address/${TOKEN_ADDRESS}`,
    })
    expect(result.supply).toEqual({
      total_supply: { raw: "1000000", formatted: formatAmount(1_000_000n, 18) },
      cap: null,
      max_supply: null,
    })
    expect(result.findings).toEqual([
      {
        severity: "high",
        area: "code",
        finding: "the code that runs is not verified: what it can do is guessed from its selectors",
        evidence: { verified: false },
        confidence: "high",
      },
      {
        severity: "high",
        area: "mint",
        finding: expect.any(String),
        evidence: { functions: ["mint(address,uint256)"] },
        confidence: "low",
      },
    ])
    expect(result.unknowns).toEqual([HOLDERS_UNKNOWN, TRADE_UNKNOWN, "who may call the functions behind mint"])
    expect(result.price.status).toBeDefined()
  })

  test("a lookup that failed is an unknown naming the failure, never a finding", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)

    const result = await risk()

    expect(result.verified.contract.status).toBe("not_read")
    expect(result.findings.filter(({ area }) => area === "code")).toEqual([])
    expect(result.unknowns).toContainEqual(
      expect.stringContaining("the verified sources of the contract could not be read"),
    )
  })

  test("a verified token's cap and max supply come from its getters, and what its code does is unknown", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, { ...TOKEN_ANSWERS, "cap()": answerOf(5_000_000n), "maxSupply()": answerOf(9n) })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [...TOKEN_GETTERS, getter("cap", "uint256"), getter("maxSupply", "uint256")],
    })

    const result = await risk()

    expect(result.findings).toEqual([])
    expect(result.supply).toEqual({
      total_supply: { raw: "1000000", formatted: formatAmount(1_000_000n, 18) },
      cap: { raw: "5000000", formatted: formatAmount(5_000_000n, 18) },
      max_supply: { raw: "9", formatted: formatAmount(9n, 18) },
    })
    expect(result.unknowns).toEqual([HOLDERS_UNKNOWN, TRADE_UNKNOWN, "what each function's code does beyond its name"])
  })

  test("a contract that answers neither totalSupply nor decimals may not be a token", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, {})
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [getter("owner")] })
    const result = await risk()
    expect(result.findings).toEqual([
      {
        severity: "info",
        area: "code",
        finding: "it may not be a token",
        evidence: { unanswered: ["decimals()", "totalSupply()"] },
        confidence: "medium",
      },
    ])
    expect(result.supply.total_supply).toBeNull()
  })

  test("an account is refused, as contract refuses it", async () => {
    const { risk } = setupRisk()
    await expect(risk({ token: HARDHAT_ADDRESS_0 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: `${HARDHAT_ADDRESS_0} is an account, not a contract, on Ethereum at block 100.`,
    })
    await expect(risk({ token: undefined })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

describe("risk: a proxy", () => {
  function proxied(slots: [string, string | bigint][]) {
    const rig = setupRisk()
    addStatic(rig.fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    rig.fake.addContract(IMPLEMENTATION_ADDRESS)
    for (const [slot, value] of slots) rig.fake.setStorage(TOKEN_ADDRESS, slot, BigInt(value))
    rig.services.sourcify.add(1, IMPLEMENTATION_ADDRESS, {
      abi: [...TOKEN_GETTERS, write("upgradeTo", ["address"])],
    })
    return rig
  }

  test("a minimal proxy is fixed to its implementation", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    fake.addContract(IMPLEMENTATION_ADDRESS)
    fake.setCode(
      TOKEN_ADDRESS,
      `0x363d3d373d3d3d363d73${IMPLEMENTATION_ADDRESS.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`,
    )
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: TOKEN_GETTERS })
    const result = await risk()
    expect(result.findings).toEqual([
      {
        severity: "info",
        area: "upgrade",
        finding: expect.stringContaining("fixed to its implementation"),
        evidence: { type: "eip1167", implementation: IMPLEMENTATION_ADDRESS },
        confidence: "high",
      },
    ])
  })

  test("an EIP-1967 proxy can be replaced by its admin, a key, and that is said once", async () => {
    const { risk } = proxied([
      [EIP1967_IMPLEMENTATION_SLOT, IMPLEMENTATION_ADDRESS],
      [EIP1967_ADMIN_SLOT, HARDHAT_ADDRESS_0],
    ])
    const result = await risk()
    expect(result.controllers).toEqual([{ role: "proxy_admin", address: HARDHAT_ADDRESS_0, kind: "key" }])
    expect(result.findings.filter(({ area }) => area === "upgrade")).toEqual([
      {
        severity: "high",
        area: "upgrade",
        finding: "the code can be replaced",
        evidence: {
          type: "eip1967",
          implementation: IMPLEMENTATION_ADDRESS,
          admin: HARDHAT_ADDRESS_0,
          admin_kind: "key",
        },
        confidence: "high",
      },
    ])
    expect(result.findings).toContainEqual({
      severity: "medium",
      area: "control",
      finding: "a single key controls powers above",
      evidence: { address: HARDHAT_ADDRESS_0, kind: "key", roles: ["proxy_admin"], areas: ["upgrade"] },
      confidence: "medium",
    })
  })

  test("a proxy admin that is a Safe is a multisig with its threshold, and is not a single key", async () => {
    const { fake, risk } = proxied([
      [EIP1967_IMPLEMENTATION_SLOT, IMPLEMENTATION_ADDRESS],
      [EIP1967_ADMIN_SLOT, SAFE],
    ])
    addStatic(fake, SAFE, safeAnswers(2, [HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, HOLDER_ADDRESS]))
    const result = await risk()
    expect(result.controllers).toEqual([
      {
        role: "proxy_admin",
        address: SAFE,
        kind: "multisig",
        threshold: 2,
        owners: [HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1, HOLDER_ADDRESS],
        owners_omitted: 0,
      },
    ])
    expect(result.findings[0]?.evidence).toMatchObject({ admin: SAFE, admin_kind: "multisig" })
    expect(result.findings.some(({ finding }) => finding === "a single key controls powers above")).toBe(false)
  })

  test("a ZeppelinOS proxy's admin that is a timelock has its delay", async () => {
    const { fake, risk } = proxied([
      [ZOS_IMPLEMENTATION_SLOT, IMPLEMENTATION_ADDRESS],
      [ZOS_ADMIN_SLOT, TIMELOCK],
    ])
    addStatic(fake, TIMELOCK, { "getMinDelay()": answerOf(86_400n) })
    const result = await risk()
    expect(result.proxy).toMatchObject({ type: "zos", admin: TIMELOCK })
    expect(result.controllers).toEqual([
      { role: "proxy_admin", address: TIMELOCK, kind: "timelock", delay_seconds: 86_400 },
    ])
    expect(result.findings[0]).toMatchObject({ area: "upgrade", evidence: { admin_kind: "timelock" } })
  })

  test("a proxy with no admin is medium confidence, and who may replace its code is unknown", async () => {
    const { risk } = proxied([[EIP1967_IMPLEMENTATION_SLOT, IMPLEMENTATION_ADDRESS]])
    const result = await risk()
    expect(result.findings[0]).toMatchObject({ severity: "high", area: "upgrade", confidence: "medium" })
    expect(result.unknowns).toContainEqual(expect.stringContaining("who may replace the code"))
  })

  test("a beacon's owner is read at the block as a controller", async () => {
    const { fake, risk } = proxied([[EIP1967_BEACON_SLOT, BEACON]])
    addStatic(fake, BEACON, {
      "implementation()": answerOf(IMPLEMENTATION_ADDRESS),
      "owner()": answerOf(HARDHAT_ADDRESS_0),
    })
    const result = await risk({ block: 90 })
    expect(result.proxy).toMatchObject({
      type: "eip1967_beacon",
      beacon: BEACON,
      implementation: IMPLEMENTATION_ADDRESS,
    })
    expect(result.controllers).toEqual([{ role: "beacon_owner", address: HARDHAT_ADDRESS_0, kind: "key" }])
    expect(result.findings[0]).toMatchObject({
      severity: "high",
      area: "upgrade",
      evidence: { beacon: BEACON, beacon_owner: HARDHAT_ADDRESS_0, beacon_owner_kind: "key" },
    })
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("a beacon that does not answer owner() leaves who controls it unknown", async () => {
    const { fake, risk } = proxied([[EIP1967_BEACON_SLOT, BEACON]])
    addStatic(fake, BEACON, { "implementation()": answerOf(IMPLEMENTATION_ADDRESS) })
    const result = await risk()
    expect(result.controllers).toEqual([])
    expect(result.unknowns).toContainEqual(expect.stringContaining("who controls the beacon"))
  })
})

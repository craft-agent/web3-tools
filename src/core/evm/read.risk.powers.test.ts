import { beforeEach, describe, expect, test } from "bun:test"
import { TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { addStatic, dispatcherCode } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV } from "./read.fixtures"
import { answerOf, getter, setupRisk, TOKEN_ANSWERS, TOKEN_GETTERS, write } from "./read.risk.fixtures"
import { SEVERITIES } from "./read.risk.schema"
import { selectorOf } from "./testing.contracts"
import { HARDHAT_ADDRESS_0 } from "./testing.sign"

const WRITES = [
  write("mint", ["address", "uint256"]),
  write("pause"),
  write("blacklist", ["address"]),
  write("enableTrading"),
  write("upgradeTo", ["address"]),
  write("setBuyFee", ["uint256"]),
  write("setMaxTxAmount", ["uint256"]),
  write("withdraw"),
  write("burn", ["uint256"]),
  write("transferOwnership", ["address"]),
]

const SEVERITY_OF_AREA = {
  mint: "high",
  pause: "high",
  blocklist: "high",
  trading: "high",
  upgrade: "high",
  fees: "medium",
  limits: "medium",
  funds: "medium",
  burn: "medium",
  control: "info",
} as const

const AC_UNKNOWN = "who holds the roles granted with grantRole (RoleGranted and RoleRevoked events are not read)"

beforeEach(resetVerifiedCache)

describe("risk: powers", () => {
  test("a verified ABI's powers have the severity of their class and medium confidence, with the current fee values", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, {
      ...TOKEN_ANSWERS,
      "buyFee()": answerOf(5n),
      "sellTax()": answerOf(7n),
      "maxTxAmount()": answerOf(1_000n),
      "treasury()": answerOf(HARDHAT_ADDRESS_0),
    })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        ...TOKEN_GETTERS,
        ...WRITES,
        getter("buyFee", "uint256"),
        getter("sellTax", "uint256"),
        getter("maxTxAmount", "uint256"),
        getter("treasury"),
      ],
    })

    const { findings } = await risk()

    expect(findings.map(({ area, severity }) => [area, severity])).toEqual([
      ["blocklist", "high"],
      ["mint", "high"],
      ["pause", "high"],
      ["trading", "high"],
      ["upgrade", "high"],
      ["burn", "medium"],
      ["fees", "medium"],
      ["funds", "medium"],
      ["limits", "medium"],
      ["control", "info"],
    ])
    expect(new Set(findings.map(({ confidence }) => confidence))).toEqual(new Set(["medium"]))
    for (const { area, severity } of findings)
      expect(severity).toBe(SEVERITY_OF_AREA[area as keyof typeof SEVERITY_OF_AREA])
    expect(findings.find(({ area }) => area === "fees")?.evidence).toEqual({
      functions: ["setBuyFee(uint256)"],
      current_values: { "buyFee()": "5", "sellTax()": "7" },
    })
    expect(findings.find(({ area }) => area === "limits")?.evidence).toEqual({
      functions: ["setMaxTxAmount(uint256)"],
      current_values: { "maxTxAmount()": "1000" },
    })
    expect(findings.find(({ area }) => area === "mint")?.evidence).toEqual({ functions: ["mint(address,uint256)"] })
  })

  test("guessed names are low confidence, whatever their class", async () => {
    const mint = selectorOf("mint(address,uint256)")
    const setTax = selectorOf("setTax(uint256)")
    const { fake, services, risk } = setupRisk({}, ALL_SOURCES_ENV)
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    fake.setCode(TOKEN_ADDRESS, dispatcherCode(mint, setTax))
    services.signatures.add(`0x${mint}`, "mint(address,uint256)").add(`0x${setTax}`, "setTax(uint256)")

    const { findings } = await risk()

    expect(findings.map(({ area, severity, confidence }) => [area, severity, confidence])).toEqual([
      ["code", "high", "high"],
      ["mint", "high", "low"],
      ["fees", "medium", "low"],
    ])
  })

  test("a word that names no power is not one", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_GETTERS, write("setBanner", ["string"])] })
    expect((await risk()).findings).toEqual([])
  })

  test("AccessControl leaves who holds the roles unknown", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        ...TOKEN_GETTERS,
        {
          type: "function",
          name: "hasRole",
          inputs: [{ type: "bytes32" }, { type: "address" }],
          outputs: [{ type: "bool" }],
          stateMutability: "view",
        },
        write("grantRole", ["bytes32", "address"]),
        write("mint", ["address", "uint256"]),
      ],
    })
    const { unknowns } = await risk()
    expect(unknowns).toContain(AC_UNKNOWN)
    expect(unknowns).toContain("who may call the functions behind mint")
  })

  test("a role getter that names a holder answers who may call, so that is not unknown", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, { ...TOKEN_ANSWERS, "owner()": answerOf(HARDHAT_ADDRESS_0) })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [...TOKEN_GETTERS, getter("owner"), write("mint", ["address", "uint256"])],
    })
    const { unknowns } = await risk()
    expect(unknowns.some((text) => text.startsWith("who may call"))).toBe(false)
  })

  test("a token that reads paused is a high finding with high confidence", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, { ...TOKEN_ANSWERS, "paused()": answerOf(1n) })
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_GETTERS, getter("paused", "bool")] })
    expect((await risk()).findings).toEqual([
      {
        severity: "high",
        area: "pause",
        finding: "transfers are paused now",
        evidence: { paused: true },
        confidence: "high",
      },
    ])
  })

  test("findings are sorted by severity, then area, and say nothing of a role or a function by name", async () => {
    const { fake, services, risk } = setupRisk()
    addStatic(fake, TOKEN_ADDRESS, {
      ...TOKEN_ANSWERS,
      "owner()": answerOf(HARDHAT_ADDRESS_0),
      "paused()": answerOf(1n),
      "buyFee()": answerOf(5n),
    })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [...TOKEN_GETTERS, ...WRITES, getter("owner"), getter("paused", "bool"), getter("buyFee", "uint256")],
    })

    const { findings, controllers } = await risk()

    const keys = findings.map(({ severity, area }) => `${SEVERITIES.indexOf(severity)}:${area}`)
    expect(keys).toEqual([...keys].sort())
    expect(findings.length).toBeGreaterThan(10)
    const names = [
      ...controllers.map(({ role }) => role),
      ...findings.flatMap(({ evidence }) =>
        ((evidence.functions as string[] | undefined) ?? []).map((signature) => signature.split("(")[0] as string),
      ),
      "owner",
    ]
    for (const { finding } of findings) {
      for (const name of names) expect(finding).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
  })
})

describe("risk: reads that fail inside", () => {
  test("a failed state batch becomes unknowns, and the token's facts are read on their own", async () => {
    const { fake, services, risk } = setupRisk({ failCalls: [1] })
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_GETTERS })

    const result = await risk()

    expect(result.name).toBe("Tkn")
    expect(result.decimals).toBe(18)
    expect(result.findings).toEqual([])
    expect(result.unknowns).toContainEqual(expect.stringMatching(/^name\(\) was not read: upstream_error/))
    expect(result.unknowns).toContainEqual(expect.stringMatching(/^totalSupply\(\) was not read: upstream_error/))
  })

  test("a failed read of the token's facts is an unknown, and it is not called not a token", async () => {
    const { fake, services, risk } = setupRisk({ failCalls: [1] })
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.signatures.failure = 500
    fake.setCode(TOKEN_ADDRESS, dispatcherCode("12345678"))

    const result = await risk()

    expect(result.name).toBeNull()
    expect(result.findings.map(({ area }) => area)).toEqual(["code"])
    expect(result.unknowns).toContainEqual(
      expect.stringMatching(/^name\(\), symbol\(\), decimals\(\), totalSupply\(\) could not be read \(upstream_error/),
    )
    expect(result.unknowns).toContainEqual(expect.stringContaining("signature lookup of 1 selector"))
  })

  test("a state getter that reverted is named, and more than 25 are counted", async () => {
    const { fake, services, risk } = setupRisk()
    const names = Array.from({ length: 30 }, (_, index) => `value${String(index).padStart(2, "0")}`)
    addStatic(fake, TOKEN_ADDRESS, TOKEN_ANSWERS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [...TOKEN_GETTERS, ...names.map((name) => getter(name, "uint256"))],
    })
    const { unknowns } = await risk()
    expect(unknowns).toContain("value00() was not read: the call reverted")
    expect(unknowns).toContain("9 more state getters were not read (at most 25 are)")
  })
})

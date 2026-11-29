import { describe, expect, test } from "bun:test"
import { classifyPowers, powersOfName } from "./contract.powers"

describe("powersOfName", () => {
  test("a name is every class it matches, not the first", () => {
    expect(powersOfName("mintFee")).toEqual(["mint", "fees"])
    expect(powersOfName("withdrawFees")).toEqual(["fees", "funds"])
    expect(powersOfName("setTradingFee")).toEqual(["fees", "trading"])
    expect(powersOfName("burnAndPause")).toEqual(["burn", "pause"])
  })

  test("names that only look like a power match nothing", () => {
    for (const name of [
      "setBanner",
      "bankroll",
      "bank",
      "urban",
      "feed",
      "setPriceFeed",
      "setCoffee",
      "minimum",
      "blockNumber",
      "setBlockListener",
      "transfer",
      "approve",
      "setUnlimited",
      "relaxTx",
    ]) {
      expect(powersOfName(name)).toEqual([])
    }
  })

  test("each class is found in the names tokens use", () => {
    const expected: Record<string, string[]> = {
      mint: ["mint", "mintTo", "setMinter", "MINT"],
      burn: ["burn", "burnFrom"],
      pause: ["pause", "unpause", "setPauser"],
      blocklist: [
        "addBlackList",
        "removeBlackList",
        "blocklist",
        "setDenyList",
        "ban",
        "unban",
        "freeze",
        "unfreezeAccount",
      ],
      fees: ["setFee", "setTax", "setBuyFee", "updateTaxFee"],
      limits: [
        "setMaxTxAmount",
        "setMaxWalletSize",
        "setMaxTransaction",
        "setLimits",
        "setCooldown",
        "setCooldownTime",
      ],
      trading: ["enableTrading", "openTrading", "setTrading", "startTrading"],
      upgrade: ["upgradeTo", "upgradeToAndCall", "setImplementation", "upgradeAndCall"],
      control: ["transferOwnership", "renounceOwnership", "acceptOwnership", "grantRole", "revokeRole", "setAdmin"],
      funds: ["withdraw", "withdrawAll", "rescueTokens", "sweep", "recoverERC20", "skim", "emergencyWithdraw"],
    }
    for (const [powerClass, names] of Object.entries(expected)) {
      for (const name of names) expect(powersOfName(name)).toContain(powerClass as never)
    }
  })

  test("words are split at capitals, acronyms, underscores and digits", () => {
    expect(powersOfName("set_max_tx_amount")).toEqual(["limits"])
    expect(powersOfName("setMaxTX")).toEqual(["limits"])
    expect(powersOfName("mint2")).toEqual(["mint"])
  })
})

describe("classifyPowers", () => {
  const named = (...signatures: string[]) =>
    signatures.map((signature) => ({ name: signature.slice(0, signature.indexOf("(")), signature }))

  test("one entry per class that matches, in the order of the classes, each function once", () => {
    const powers = classifyPowers(
      named(
        "mintFee(uint256)",
        "mint(address,uint256)",
        "setBanner(string)",
        "mint(address,uint256)",
        "withdrawFees()",
      ),
      "verified_abi",
    )
    expect(powers).toEqual([
      {
        class: "mint",
        functions: ["mintFee(uint256)", "mint(address,uint256)"],
        functions_omitted: 0,
        basis: "verified_abi",
      },
      { class: "fees", functions: ["mintFee(uint256)", "withdrawFees()"], functions_omitted: 0, basis: "verified_abi" },
      { class: "funds", functions: ["withdrawFees()"], functions_omitted: 0, basis: "verified_abi" },
    ])
  })

  test("a class lists at most 8 functions and counts the rest; the basis is carried", () => {
    const functions = Array.from({ length: 11 }, (_, index) => `mint${index}()`)
    const [power] = classifyPowers(named(...functions), "guessed_selectors")
    expect(power?.functions).toEqual(functions.slice(0, 8))
    expect(power).toMatchObject({ class: "mint", functions_omitted: 3, basis: "guessed_selectors" })
  })

  test("no functions, or names that match nothing, give no powers", () => {
    expect(classifyPowers([], "verified_abi")).toEqual([])
    expect(classifyPowers(named("setBanner(string)", "bankroll()"), "verified_abi")).toEqual([])
  })
})

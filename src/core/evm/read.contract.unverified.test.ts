import { beforeEach, describe, expect, test } from "bun:test"
import { IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { MAX_SELECTORS } from "./contract.selectors"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { dispatcherCode } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV, setupRead } from "./read.fixtures"
import { selectorOf } from "./testing.contracts"

const MINT = selectorOf("mint(address,uint256)")
const BANNER = selectorOf("setBanner(string)")
const TRANSFER = selectorOf("transfer(address,uint256)")
const WITHDRAW = selectorOf("withdraw()")
const UNKNOWN = "12345678"

beforeEach(resetVerifiedCache)

function setup() {
  const rig = setupRead("ethereum", ALL_SOURCES_ENV)
  rig.services.signatures
    .add(`0x${MINT}`, "mint(address,uint256)")
    .add(`0x${BANNER}`, "setBanner(string)")
    .add(`0x${TRANSFER}`, "transfer(address,uint256)")
    .add(`0x${WITHDRAW}`, "withdraw()")
  return {
    ...rig,
    read: async (args: Record<string, unknown>) =>
      (await rig.call({ method: "contract", address: TOKEN_ADDRESS, ...args })).contract!,
  }
}

describe("contract: no verified ABI", () => {
  test("the selectors in the code with guessed names, and the powers they suggest, as guesses", async () => {
    const { fake, read } = setup()
    fake.setCode(TOKEN_ADDRESS, dispatcherCode(MINT, BANNER, TRANSFER, UNKNOWN))

    const result = await read({})

    expect(result.verified).toMatchObject({ contract: { status: "unverified" }, implementation: null })
    expect(result.guessed).toEqual({
      from: "contract",
      address: TOKEN_ADDRESS,
      selectors: 4,
      selectors_omitted: 0,
      functions: [
        { selector: `0x${MINT}`, signatures: ["mint(address,uint256)"] },
        { selector: `0x${BANNER}`, signatures: ["setBanner(string)"] },
        { selector: `0x${TRANSFER}`, signatures: ["transfer(address,uint256)"] },
        { selector: `0x${UNKNOWN}`, signatures: [] },
      ],
    })
    expect(result.powers).toEqual([
      { class: "mint", functions: ["mint(address,uint256)"], functions_omitted: 0, basis: "guessed_selectors" },
    ])
    expect(result.functions).toEqual({ read: [], read_omitted: 0, write: [], write_omitted: 0 })
    expect([result.events, result.errors, result.notices, result.state]).toEqual([[], [], [], []])
    expect(result.name).toBeNull()
    expect(result.storage_layout).toBe(false)
    expect(result.not_read).toEqual([
      "abi of the contract: it is not verified",
      "functions, events, errors, notices and state: no verified ABI to read them from",
    ])
  })

  test("push data is not read as code: a selector hidden inside a PUSH32 is not found", async () => {
    const { fake, read } = setup()
    const hidden = `7f63${WITHDRAW}14${"00".repeat(26)}`
    fake.setCode(TOKEN_ADDRESS, `${dispatcherCode(MINT)}${hidden}`)
    const result = await read({})
    expect(result.guessed?.functions.map(({ selector }) => selector)).toEqual([`0x${MINT}`])
  })

  test("a selector lookup that failed is not_read, never an unknown selector", async () => {
    const { fake, services, read } = setup()
    fake.setCode(TOKEN_ADDRESS, dispatcherCode(MINT, UNKNOWN))
    services.signatures.failure = 500
    const result = await read({})
    expect(result.guessed?.functions).toEqual([
      { selector: `0x${MINT}`, signatures: null },
      { selector: `0x${UNKNOWN}`, signatures: null },
    ])
    expect(result.powers).toEqual([])
    expect(result.not_read).toContainEqual(expect.stringContaining("signature lookup of 2 selectors: upstream_error"))
  })

  test("at most 120 selectors are looked up, and the rest are counted", async () => {
    const { fake, read } = setup()
    const selectors = Array.from({ length: MAX_SELECTORS + 10 }, (_, index) => index.toString(16).padStart(8, "0"))
    fake.setCode(TOKEN_ADDRESS, dispatcherCode(...selectors))
    const { guessed } = await read({})
    expect(guessed).toMatchObject({ selectors: MAX_SELECTORS + 10, selectors_omitted: 10 })
    expect(guessed?.functions).toHaveLength(MAX_SELECTORS)
  })
})

describe("contract: an unverified proxy", () => {
  test("the implementation's code is read at the same block, not the proxy's", async () => {
    const { fake, read } = setup()
    fake
      .setCode(TOKEN_ADDRESS, dispatcherCode("aaaaaaaa"))
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .setCode(IMPLEMENTATION_ADDRESS, dispatcherCode(WITHDRAW))
    const result = await read({ block: 90 })
    expect(result.proxy).toMatchObject({ type: "eip1967", implementation: IMPLEMENTATION_ADDRESS })
    expect(result.guessed).toMatchObject({
      from: "implementation",
      address: IMPLEMENTATION_ADDRESS,
      functions: [{ selector: `0x${WITHDRAW}`, signatures: ["withdraw()"] }],
    })
    expect(result.powers).toMatchObject([{ class: "funds", basis: "guessed_selectors" }])
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("an implementation with no code at the block falls back to the proxy's own, and says so", async () => {
    const { fake, read } = setup()
    fake
      .setCode(TOKEN_ADDRESS, dispatcherCode(MINT))
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    const result = await read({})
    expect(result.guessed).toMatchObject({ from: "contract", address: TOKEN_ADDRESS })
    expect(result.not_read).toContainEqual(
      expect.stringContaining(`the implementation ${IMPLEMENTATION_ADDRESS} holds no code`),
    )
  })
})

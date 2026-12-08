import { beforeEach, describe, expect, test } from "bun:test"
import { ADMIN_ADDRESS, IMPLEMENTATION_ADDRESS, TOKEN_ADDRESS } from "./abi.fixtures"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { abiError, abiEvent, abiFunction, addStatic, vaultAnswers, VAULT_ABI } from "./read.contract.fixtures"
import { ALL_SOURCES_ENV, setupRead } from "./read.fixtures"
import { blockHashOf } from "./testing.shapes"
import { HARDHAT_ADDRESS_0, HARDHAT_ADDRESS_1 } from "./testing.sign"

const LAYOUT = {
  storage: [{ label: "owner", offset: 0, slot: "0", type: "t_address" }],
  types: { t_address: { encoding: "inplace", label: "address", numberOfBytes: "20" } },
}

beforeEach(resetVerifiedCache)

function setup(chain = "ethereum") {
  const rig = setupRead(chain, ALL_SOURCES_ENV)
  return {
    ...rig,
    read: async (args: Record<string, unknown>) => (await rig.call({ method: "contract", ...args })).contract!,
  }
}

describe("contract: a verified contract", () => {
  test("its ABI, deployment, powers and state, all read at one block", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, vaultAnswers(HARDHAT_ADDRESS_0))
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: VAULT_ABI,
      name: "Vault",
      match: "exact_match",
      storageLayout: LAYOUT,
      userdoc: {
        methods: { "mintFee(uint256)": { notice: "Sets the mint fee." } },
        errors: { "Unauthorized(address)": [{ notice: "Not allowed." }] },
      },
      deployment: { deployer: ADMIN_ADDRESS, transactionHash: `0x${"2f".repeat(32)}`, blockNumber: "12" },
    })

    const result = await read({ address: TOKEN_ADDRESS.toLowerCase(), block: 90 })

    expect(result).toMatchObject({
      chain: "ethereum",
      address: TOKEN_ADDRESS,
      ens: null,
      block: { number: "90", hash: blockHashOf(90n) },
      code_size: 5,
      proxy: null,
      verified: { contract: { status: "verified", name: "Vault", match: "exact_match" }, implementation: null },
      name: "Vault",
      compiler: "0.8.24+commit.e11b9ed9",
      match: "exact_match",
      deployment: { deployer: ADMIN_ADDRESS, transaction: `0x${"2f".repeat(32)}`, block: "12" },
      events: [{ signature: "Deposited(address,uint256)", origin: "contract" }],
      events_omitted: 0,
      errors: [{ signature: "Unauthorized(address)", origin: "contract" }],
      notices: [
        { item: "mintFee(uint256)", origin: "contract", text: "Sets the mint fee." },
        { item: "Unauthorized(address)", origin: "contract", text: "Not allowed." },
      ],
      guessed: null,
      storage_layout: true,
      not_read: [],
    })
    expect(result.functions.read.map(({ signature }) => signature).slice(0, 3)).toEqual([
      "owner()",
      "paused()",
      "name()",
    ])
    expect(result.functions.read.find(({ signature }) => signature === "balanceOf(address)")?.mutability).toBe("view")
    expect(result.functions.write.map(({ signature, mutability }) => `${signature} ${mutability}`)).toEqual([
      "mintFee(uint256) nonpayable",
      "setBanner(string) nonpayable",
      "withdrawFees() nonpayable",
      "transferOwnership(address) nonpayable",
      "deposit() payable",
    ])
    expect(result.powers).toEqual([
      { class: "mint", functions: ["mintFee(uint256)"], functions_omitted: 0, basis: "verified_abi" },
      { class: "fees", functions: ["mintFee(uint256)", "withdrawFees()"], functions_omitted: 0, basis: "verified_abi" },
      { class: "control", functions: ["transferOwnership(address)"], functions_omitted: 0, basis: "verified_abi" },
      { class: "funds", functions: ["withdrawFees()"], functions_omitted: 0, basis: "verified_abi" },
    ])
    expect(result.state.map(({ function: signature, value }) => [signature, value])).toEqual([
      ["owner()", HARDHAT_ADDRESS_0],
      ["paused()", false],
      ["name()", "Vault"],
      ["symbol()", "VLT"],
      ["decimals()", "18"],
      ["totalSupply()", "1000"],
    ])
    expect(result.state[2]).toEqual({ function: "name()", type: "string", value: "Vault" })
    expect(result.state_omitted).toBe(0)
    expect(result.state_unread).toEqual([
      { function: "broken()", reason: "the call reverted" },
      { function: "garbled()", reason: "its answer does not decode as address" },
    ])
    const blocks = fake.stateBlocks()
    expect(blocks.length).toBeGreaterThanOrEqual(7)
    expect(new Set(blocks)).toEqual(new Set(["0x5a"]))
  })

  test("a constant, a function with arguments and one with several results are not state", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, vaultAnswers(HARDHAT_ADDRESS_0))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: VAULT_ABI })
    const { state, state_unread } = await read({ address: TOKEN_ADDRESS })
    const called = [...state.map((entry) => entry.function), ...state_unread.map((entry) => entry.function)]
    expect(called).not.toContain("DOMAIN_SEPARATOR()")
    expect(called).not.toContain("balanceOf(address)")
    expect(called).not.toContain("config()")
  })

  test("the state is cut at 25 functions, owner first and the rest alphabetically, and the rest counted", async () => {
    const { fake, services, read } = setup()
    const names = Array.from({ length: 30 }, (_, index) => `value${String(index).padStart(2, "0")}`)
    const answers = Object.fromEntries(
      names.map((name, index) => [`${name}()`, `0x${index.toString(16).padStart(64, "0")}`]),
    )
    addStatic(fake, TOKEN_ADDRESS, { ...answers, "owner()": vaultAnswers(HARDHAT_ADDRESS_1)["owner()"] as string })
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        ...names.map((name) => abiFunction(name, [], ["uint256"], "pure")),
        abiFunction("owner", [], ["address"], "view"),
      ],
    })
    const result = await read({ address: TOKEN_ADDRESS })
    expect(result.state).toHaveLength(25)
    expect(result.state.map((entry) => entry.function)).toEqual([
      "owner()",
      ...names.slice(0, 24).map((name) => `${name}()`),
    ])
    expect(result.state_omitted).toBe(6)
    expect(result.state_unread).toEqual([])
  })

  test("every list is cut at its cap and says how many it left out", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    const count = <T>(length: number, make: (index: number) => T) => Array.from({ length }, (_, index) => make(index))
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [
        ...count(90, (index) => abiFunction(`r${index}`, ["uint256"], ["uint256"], "view")),
        ...count(85, (index) => abiFunction(`w${index}`, ["uint256"], [], "nonpayable")),
        ...count(85, (index) => abiEvent(`E${index}`, ["uint256"])),
        ...count(45, (index) => abiError(`Err${index}`, [])),
      ],
      userdoc: {
        methods: Object.fromEntries(count(45, (index) => [`w${index}(uint256)`, { notice: `Writes ${index}.` }])),
      },
    })
    const result = await read({ address: TOKEN_ADDRESS })
    expect(result.functions.read).toHaveLength(80)
    expect(result.functions.read_omitted).toBe(10)
    expect(result.functions.write).toHaveLength(80)
    expect(result.functions.write_omitted).toBe(5)
    expect(result.events).toHaveLength(80)
    expect(result.events_omitted).toBe(5)
    expect(result.errors).toHaveLength(40)
    expect(result.errors_omitted).toBe(5)
    expect(result.notices).toHaveLength(40)
    expect(result.notices_omitted).toBe(5)
    expect(result.powers).toEqual([])
  })

  test("a function whose ABI gives no mutability is a write, listed with null", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS)
    const { stateMutability: _dropped, ...bare } = abiFunction("mystery", [], [], "view")
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [bare] })
    const result = await read({ address: TOKEN_ADDRESS })
    expect(result.functions.write).toEqual([{ signature: "mystery()", mutability: null, origin: "contract" }])
    expect(result.functions.read).toEqual([])
  })

  test("an ENS name is resolved and shown", async () => {
    const { fake, services, read } = setup()
    fake.addContract(TOKEN_ADDRESS).addEnsName("vault.eth", TOKEN_ADDRESS.toLowerCase())
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: VAULT_ABI })
    expect(await read({ address: "Vault.eth" })).toMatchObject({ address: TOKEN_ADDRESS, ens: "vault.eth" })
  })
})

describe("contract: a proxy", () => {
  test("the implementation's items first, the proxy's own after, and the layout from the implementation", async () => {
    const { fake, services, read } = setup()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, {
      abi: [abiFunction("upgradeTo", ["address"], [], "nonpayable")],
      name: "Proxy",
    })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, {
      abi: [
        abiFunction("burn", ["uint256"], [], "nonpayable"),
        abiFunction("upgradeTo", ["address"], [], "nonpayable"),
      ],
      name: "Logic",
      storageLayout: LAYOUT,
    })

    const result = await read({ address: TOKEN_ADDRESS })

    expect(result.proxy).toMatchObject({ type: "eip1967", implementation: IMPLEMENTATION_ADDRESS })
    expect(result.verified.implementation).toMatchObject({ status: "verified", name: "Logic" })
    expect(result.name).toBe("Proxy")
    expect(result.functions.write).toEqual([
      { signature: "burn(uint256)", mutability: "nonpayable", origin: "implementation" },
      { signature: "upgradeTo(address)", mutability: "nonpayable", origin: "implementation" },
    ])
    expect(result.powers.map((power) => power.class)).toEqual(["burn", "upgrade"])
    expect(result.storage_layout).toBe(true)
  })

  test("a proxy whose implementation is unverified says so, and lists only the proxy's own items", async () => {
    const { fake, services, read } = setup()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
      .addContract(IMPLEMENTATION_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [abiFunction("upgradeTo", ["address"], [], "nonpayable")] })
    const result = await read({ address: TOKEN_ADDRESS })
    expect(result.verified.implementation?.status).toBe("unverified")
    expect(result.guessed).toBeNull()
    expect(result.storage_layout).toBe(false)
    expect(result.not_read).toEqual([`abi of the implementation ${IMPLEMENTATION_ADDRESS}: it is not verified`])
  })
})

describe("contract: what is not a contract, and what failed", () => {
  test("an account is refused, naming the chain and the block", async () => {
    const { fake, read } = setup()
    await expect(read({ address: HARDHAT_ADDRESS_0 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: `${HARDHAT_ADDRESS_0} is an account, not a contract, on Ethereum at block 100.`,
    })
    await expect(read({ address: HARDHAT_ADDRESS_0, block: 7 })).rejects.toMatchObject({
      message: expect.stringContaining("at block 7"),
    })
    expect(fake.requestsOf("eth_getCode").length).toBeGreaterThan(0)
  })

  test("an EIP-7702 delegated account is refused, naming its delegate", async () => {
    const { fake, read } = setup()
    fake.setCode(HARDHAT_ADDRESS_0, `0xef0100${HARDHAT_ADDRESS_1.slice(2).toLowerCase()}`)
    await expect(read({ address: HARDHAT_ADDRESS_0 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: expect.stringContaining(`it delegates to ${HARDHAT_ADDRESS_1}`),
    })
  })

  test("a lookup that failed is not_read, never unverified, and the state is not read", async () => {
    const { fake, services, read } = setup()
    addStatic(fake, TOKEN_ADDRESS, vaultAnswers(HARDHAT_ADDRESS_0))
    services.sourcify.fail(1, TOKEN_ADDRESS, 500)
    const result = await read({ address: TOKEN_ADDRESS })
    expect(result.verified.contract.status).toBe("not_read")
    expect(result.state).toEqual([])
    expect(result.not_read).toEqual([
      expect.stringContaining("abi of the contract: the verified sources could not be read"),
      "functions, events, errors, notices and state: no verified ABI to read them from",
    ])
    expect(result.guessed).toMatchObject({ from: "contract", selectors: 0, functions: [] })
  })

  test("a block hash is for the block method only, and the address is needed", async () => {
    const { call } = setupRead()
    await expect(call({ method: "contract", address: TOKEN_ADDRESS, block: blockHashOf(5n) })).rejects.toMatchObject({
      code: "invalid_argument",
    })
    await expect(call({ method: "contract" })).rejects.toMatchObject({ code: "invalid_argument" })
  })
})

import { beforeEach, describe, expect, test } from "bun:test"
import { word } from "./abi"
import { encodeCall } from "./abi.codec"
import { IMPLEMENTATION_ABI, IMPLEMENTATION_ADDRESS, TOKEN_ABI, TOKEN_ADDRESS } from "./abi.fixtures"
import { itemTopic, parseSignature } from "./abi.signature"
import { resetVerifiedCache } from "./abi.sources"
import { EIP1967_IMPLEMENTATION_SLOT } from "./proxy"
import { setupDecode } from "./read.decode.fixtures"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

const transferCall = encodeCall(parseSignature("transfer(address,uint256)"), [ALICE, "7"])
const upgradeNote = encodeCall(parseSignature("upgradeNote(string)"), ["hello"])

beforeEach(resetVerifiedCache)

describe("decode a call", () => {
  test("with a verified `to`: its ABI, the one block it was read at and the proxy facts", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI, name: "Token", match: "exact_match" })

    const result = await decode({ data: transferCall, to: TOKEN_ADDRESS.toLowerCase(), chain: "ethereum" })

    expect(result).toMatchObject({
      kind: "call",
      chain: "ethereum",
      block: { number: "100" },
      to: { address: TOKEN_ADDRESS, ens: null },
      abi: {
        contract: { status: "verified", source: "sourcify", name: "Token", match: "exact_match" },
        implementation: null,
      },
      proxy: { kind: "contract", code_size: 5, proxy: null },
      call: {
        source: "verified",
        selector: "0xa9059cbb",
        origin: "contract",
        name: "transfer",
        inputs: [
          { name: "to", value: ALICE },
          { name: "value", value: "7" },
        ],
      },
      signatures: "not_needed",
    })
    expect(result.block?.hash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(new Set(fake.stateBlocks()).size).toBe(1)
  })

  test("a suffix after the arguments is reported as trailing, and dropped ABI items are counted in the summary", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: [...TOKEN_ABI, { type: "function", name: "bad", inputs: [{}] }] })
    const sender = ALICE.slice(2).toLowerCase()
    const result = await decode({ data: `${transferCall}${sender}`, to: TOKEN_ADDRESS, chain: "ethereum" })
    expect(result.abi?.contract).toMatchObject({ status: "verified", abi_items_dropped: 1 })
    expect(result.call).toMatchObject({
      source: "verified",
      inputs: [{ value: ALICE }, { value: "7" }],
      trailing: { length: 20, data: `0x${sender}` },
    })
  })

  test("a reason that is not UTF-8 comes back as hex, marked", async () => {
    const { decode } = setupDecode()
    const data = `0x08c379a0${encodeCall(parseSignature("f(bytes)"), ["0xc328"]).slice(10)}`
    expect((await decode({ data, as: "error" })).error).toMatchObject({
      source: "known",
      kind: "error",
      message: "0xc328",
      invalid_utf8: true,
    })
  })

  test("with a proxy `to`: decoded through its implementation, at the block asked", async () => {
    const { fake, services, decode } = setupDecode()
    fake
      .addContract(TOKEN_ADDRESS)
      .setStorage(TOKEN_ADDRESS, EIP1967_IMPLEMENTATION_SLOT, BigInt(IMPLEMENTATION_ADDRESS))
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    services.sourcify.add(1, IMPLEMENTATION_ADDRESS, { abi: IMPLEMENTATION_ABI, name: "Logic" })

    const result = await decode({ data: upgradeNote, to: TOKEN_ADDRESS, chain: "ethereum", block: 90 })

    expect(result).toMatchObject({
      block: { number: "90" },
      abi: { contract: { status: "verified" }, implementation: { status: "verified", name: "Logic" } },
      proxy: { proxy: { type: "eip1967", implementation: IMPLEMENTATION_ADDRESS } },
      call: { source: "verified", origin: "implementation", name: "upgradeNote" },
    })
    expect(new Set(fake.stateBlocks())).toEqual(new Set(["0x5a"]))
  })

  test("without `to`: a known standard, and nothing read from a chain", async () => {
    const { fake, services, decode } = setupDecode()
    const result = await decode({ data: transferCall })
    expect(result).toMatchObject({
      kind: "call",
      chain: null,
      block: null,
      to: null,
      abi: null,
      proxy: null,
      call: { source: "known", name: "transfer" },
      signatures: "not_needed",
    })
    expect(fake.requests).toHaveLength(0)
    expect(services.signatures.requests).toHaveLength(0)
  })

  test("a selector no ABI knows is guessed, with candidates to check", async () => {
    const { services, decode } = setupDecode()
    const data = encodeCall(parseSignature("swap(address,uint256)"), [ALICE, 5])
    services.signatures.add(data.slice(0, 10), "swap(address,uint256)")
    const result = await decode({ data })
    expect(result.signatures).toBe("read")
    expect(result.call).toMatchObject({
      source: "guessed",
      candidates: [{ name: "swap", signature: "swap(address,uint256)" }],
    })
  })

  test("unknown, with the signature lookup not_read when it failed", async () => {
    const { services, decode } = setupDecode()
    services.signatures.failure = 500
    const result = await decode({ data: "0x12345678" })
    expect(result.call).toEqual({ source: "unknown", selector: "0x12345678" })
    expect(result.signatures).toBe("not_read")
  })

  test("an unverified `to` says so and falls back to the known standards", async () => {
    const { fake, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    const result = await decode({ data: transferCall, to: TOKEN_ADDRESS, chain: "ethereum" })
    expect(result.abi?.contract).toEqual({
      status: "unverified",
      checked: ["sourcify"],
      unchecked: [{ source: "etherscan", reason: "no ETHERSCAN_API_KEY" }],
    })
    expect(result.call?.source).toBe("known")
  })

  test("a lookup that failed is not_read in the result, never unverified", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.fail(1, TOKEN_ADDRESS, 429)
    const result = await decode({ data: transferCall, to: TOKEN_ADDRESS, chain: "ethereum" })
    expect(result.abi?.contract).toMatchObject({ status: "not_read", failures: [{ source: "sourcify" }] })
    expect(result.call?.source).toBe("known")
  })

  test("takes `to` as an ENS name, and shows the name and its address", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS).addEnsName("token.eth", TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const result = await decode({ data: transferCall, to: "Token.ETH", chain: "ethereum" })
    expect(result.to).toEqual({ address: TOKEN_ADDRESS, ens: "token.eth" })
    expect(result.call?.source).toBe("verified")
  })

  test("an address without code is an account, and decodes as known data", async () => {
    const { decode } = setupDecode()
    const result = await decode({ data: transferCall, to: ALICE, chain: "ethereum" })
    expect(result.proxy).toEqual({ kind: "account", code_size: 0, proxy: null })
    expect(result.call?.source).toBe("known")
  })
})

describe("decode a log", () => {
  const topics = [TRANSFER_TOPIC, `0x${word(BigInt(ALICE))}`, `0x${word(BigInt(TOKEN_ADDRESS))}`]

  test("is the default with `topics`, and a known event needs nothing else", async () => {
    const { fake, decode } = setupDecode()
    const result = await decode({ data: `0x${word(5n)}`, topics })
    expect(result).toMatchObject({
      kind: "log",
      chain: null,
      log: { source: "known", topic: TRANSFER_TOPIC, name: "Transfer" },
      signatures: "not_needed",
    })
    expect(result.log?.inputs?.map(({ name, value }) => [name, value])).toEqual([
      ["from", ALICE],
      ["to", TOKEN_ADDRESS],
      ["value", "5"],
    ])
    expect(fake.requests).toHaveLength(0)
  })

  test("with the verified ABI of the emitter", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const frozen = itemTopic(parseSignature("event Frozen(address indexed who)"))
    const result = await decode({
      data: "0x",
      topics: [frozen, `0x${word(BigInt(ALICE))}`],
      to: TOKEN_ADDRESS,
      chain: "ethereum",
    })
    expect(result.log).toMatchObject({
      source: "verified",
      origin: "contract",
      name: "Frozen",
      inputs: [{ name: "who", type: "address", value: ALICE }],
    })
  })

  test("a guessed event marks its indexed fields as assumed", async () => {
    const { services, decode } = setupDecode()
    const topic = itemTopic(parseSignature("Sync(address,uint256)", "event"))
    services.signatures.add(topic, "Sync(address,uint256)")
    const result = await decode({ data: `0x${word(5n)}`, topics: [topic, `0x${word(BigInt(ALICE))}`] })
    expect(result.log).toMatchObject({ source: "guessed", candidates: [{ name: "Sync", indexed_assumed: true }] })
    expect(result.signatures).toBe("read")
  })
})

describe("decode revert data", () => {
  test("`as` error: a reason, and a custom error of the verified ABI", async () => {
    const { fake, services, decode } = setupDecode()
    fake.addContract(TOKEN_ADDRESS)
    services.sourcify.add(1, TOKEN_ADDRESS, { abi: TOKEN_ABI })
    const reason = encodeCall(parseSignature("Error(string)"), ["ERC20: transfer amount exceeds balance"])
    expect((await decode({ data: reason, as: "error" })).error).toMatchObject({
      source: "known",
      kind: "error",
      message: "ERC20: transfer amount exceeds balance",
    })
    const denied = encodeCall(parseSignature("Denied(address)"), [ALICE])
    const result = await decode({ data: denied, as: "error", to: TOKEN_ADDRESS, chain: "ethereum" })
    expect(result).toMatchObject({
      kind: "error",
      error: { source: "verified", kind: "custom", name: "Denied", args: [{ name: "who", value: ALICE }] },
    })
  })
})

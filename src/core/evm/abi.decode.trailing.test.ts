import { describe, expect, test } from "bun:test"
import { encodeCall } from "./abi.codec"
import { decodeCalldata } from "./abi.decode"
import { TOKEN_ABI } from "./abi.fixtures"
import { normalizeAbi } from "./abi.normalize"
import { parseSignature } from "./abi.signature"
import { FakeSignatureDatabase } from "./testing.services"

const ALICE = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
const SUFFIX = "70997970c51812dc3a010c7d01b50e0d17dc79c8"

const transferCall = encodeCall(parseSignature("transfer(address,uint256)"), [ALICE, "7"])

function setup() {
  const database = new FakeSignatureDatabase()
  return { database, deps: { fetch: database.fetch, env: {} } }
}

describe("decodeCalldata with a suffix after the arguments", () => {
  test("a verified item reports it as trailing", async () => {
    const { deps } = setup()
    const abi = normalizeAbi(TOKEN_ABI).abi.map((item) => ({ item, origin: "contract" as const, notice: null }))
    const { decoding } = await decodeCalldata(`${transferCall}${SUFFIX}`, { abi, deps })
    expect(decoding).toMatchObject({
      source: "verified",
      name: "transfer",
      inputs: [{ value: ALICE }, { value: "7" }],
      trailing: { length: 20, data: `0x${SUFFIX}` },
    })
  })

  test("a known standard reports it too, and asks nothing", async () => {
    const { database, deps } = setup()
    const { decoding, signatures } = await decodeCalldata(`${transferCall}${SUFFIX}`, { deps })
    expect(decoding).toMatchObject({ source: "known", name: "transfer", trailing: { length: 20 } })
    expect(signatures).toBe("not_needed")
    expect(database.requests).toHaveLength(0)
  })

  test("a guessed candidate carries its own trailing, and a call without a suffix has none", async () => {
    const { database, deps } = setup()
    const data = encodeCall(parseSignature("swap(address,uint256)"), [ALICE, 5])
    database.add(data.slice(0, 10), "swap(address,uint256)")
    const plain = await decodeCalldata(data, { deps })
    expect(plain.decoding.candidates?.[0]?.trailing).toBeUndefined()
    const suffixed = await decodeCalldata(`${data}${SUFFIX}`, { deps })
    expect(suffixed.decoding).toMatchObject({
      source: "guessed",
      candidates: [{ name: "swap", trailing: { length: 20, data: `0x${SUFFIX}` } }],
    })
  })

  test("a verified item whose body is malformed is still reported as not decoding, suffix or not", async () => {
    const { deps } = setup()
    const abi = normalizeAbi(TOKEN_ABI).abi.map((item) => ({ item, origin: "contract" as const, notice: null }))
    const { decoding } = await decodeCalldata(`${transferCall.slice(0, -64)}${SUFFIX}`, { abi, deps })
    expect(decoding).toMatchObject({ source: "verified", name: "transfer", inputs: null })
    expect(decoding.trailing).toBeUndefined()
  })
})

import { describe, expect, test } from "bun:test"
import { bytesOfHex } from "../evm/abi"
import { HOOK_DEXES, hookData } from "./hook"

const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

/**
 * One hook worked out by hand for ACCOUNT's perp balance: `cctp-forward` (63 63 74 70 2d 66 6f 72 77 61 72 64) and
 * twelve zero bytes, the version 0, the length 24 (0x18), the account's 20 bytes and the destination dex 0.
 */
const PERP_HOOK =
  "0x636374702d666f7277617264000000000000000000000000" +
  "00000000" +
  "00000018" +
  "f39fd6e51aad88f6f4ce6ab8827279cfffb92266" +
  "00000000"

describe("hookData", () => {
  test("is the 56 bytes of the worked example for the perp balance", () => {
    expect(hookData(ACCOUNT, "perp")).toBe(PERP_HOOK)
    expect(bytesOfHex(PERP_HOOK)).toHaveLength(56)
  })

  test("names the spot balance with the destination dex 0xffffffff, and changes nothing else", () => {
    const spot = hookData(ACCOUNT, "spot")
    expect(spot).toBe(`${PERP_HOOK.slice(0, -8)}ffffffff`)
    expect(HOOK_DEXES).toEqual({ perp: 0, spot: 0xffffffff })
  })

  test("writes the magic as ASCII padded to 24 bytes, then the version and the length as big-endian uint32", () => {
    const bytes = bytesOfHex(hookData(ACCOUNT, "perp"))!
    expect(new TextDecoder().decode(bytes.subarray(0, 12))).toBe("cctp-forward")
    expect([...bytes.subarray(12, 24)]).toEqual(new Array(12).fill(0))
    expect([...bytes.subarray(24, 28)]).toEqual([0, 0, 0, 0])
    expect([...bytes.subarray(28, 32)]).toEqual([0, 0, 0, 24])
    expect([...bytes.subarray(52, 56)]).toEqual([0, 0, 0, 0])
  })

  test("takes the account in any case and holds its 20 bytes in lower case", () => {
    expect(hookData(ACCOUNT.toLowerCase(), "perp")).toBe(PERP_HOOK)
    expect(hookData(ACCOUNT.toUpperCase().replace("0X", "0x"), "perp")).toBe(PERP_HOOK)
  })

  test("refuses what is not an address", () => {
    expect(() => hookData("0x1234", "perp")).toThrow()
    expect(() => hookData("main", "spot")).toThrow()
  })
})

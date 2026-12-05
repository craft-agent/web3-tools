import { afterEach, describe, expect, test } from "bun:test"
import type { UserAction } from "./action"
import {
  cleanApplyVenues,
  DEST,
  deltaOf,
  DONE,
  err,
  NEW_DEST,
  perpOf,
  post,
  PURR,
  spotOf,
  updates,
  USDC,
  venue,
} from "./testing.exchange.apply.testing"
import { INSUFFICIENT_BALANCE, NOT_USDC, OPENING_FEE_UNCOVERED, UNKNOWN_TOKEN } from "./testing.exchange.apply"
import { OWNER } from "./write.fixtures"

afterEach(cleanApplyVenues)

describe("the fake exchange takes a usdSend as the venue does", () => {
  test("the perp balance goes down by the amount and the destination's up by it, booked as an internalTransfer for both", async () => {
    const fake = venue()
    expect(await post(fake, { type: "usdSend", destination: DEST, amount: "10" })).toEqual(DONE)
    expect(perpOf(fake, OWNER)).toBe("90")
    expect(perpOf(fake, DEST)).toBe("15")
    expect(deltaOf(fake, OWNER).delta).toEqual({
      type: "internalTransfer",
      usdc: "10",
      user: OWNER.toLowerCase(),
      destination: DEST.toLowerCase(),
      fee: "0.0",
    })
    expect(updates(fake, DEST)).toHaveLength(1)
  })

  test("a destination the venue has never seen gets the amount less 1 and has an account from then on", async () => {
    const fake = venue()
    expect(fake.testnet.accounts.knows(NEW_DEST)).toBe(false)
    expect(await post(fake, { type: "usdSend", destination: NEW_DEST, amount: "10" })).toEqual(DONE)
    expect(perpOf(fake, NEW_DEST)).toBe("9")
    expect(perpOf(fake, OWNER)).toBe("90")
    expect(fake.testnet.accounts.knows(NEW_DEST)).toBe(true)
    expect(fake.testnet.account(NEW_DEST).roleAnswer()).toEqual({ role: "user" })
  })

  test("more than is free is refused with a sentence, nothing moves, the destination stays unknown and the nonce stays free", async () => {
    const fake = venue()
    const nonce = fake.now
    const refused = await post(fake, { type: "usdSend", destination: NEW_DEST, amount: "101" }, nonce)
    expect(refused).toEqual(err(INSUFFICIENT_BALANCE))
    expect(perpOf(fake, OWNER)).toBe("100.0")
    expect(fake.testnet.accounts.knows(NEW_DEST)).toBe(false)
    expect(await post(fake, { type: "usdSend", destination: NEW_DEST, amount: "100" }, nonce)).toEqual(DONE)
  })

  test("an amount that does not pay the opening fee of a new account is refused", async () => {
    const fake = venue()
    expect(await post(fake, { type: "usdSend", destination: NEW_DEST, amount: "1" })).toEqual(
      err(OPENING_FEE_UNCOVERED),
    )
    expect(await post(fake, { type: "usdSend", destination: DEST, amount: "1" })).toEqual(DONE)
  })
})

describe("the fake exchange takes a spotSend as the venue does", () => {
  test("a token moves between spot balances and is booked as a spotTransfer", async () => {
    const fake = venue()
    expect(await post(fake, { type: "spotSend", destination: DEST, token: PURR, amount: "4" })).toEqual(DONE)
    expect(spotOf(fake, OWNER, 1)).toBe("6")
    expect(spotOf(fake, DEST, 1)).toBe("4")
    expect(deltaOf(fake, OWNER).delta).toMatchObject({
      type: "spotTransfer",
      token: "PURR",
      amount: "4",
      destination: DEST.toLowerCase(),
    })
    expect(spotOf(fake, OWNER, 0)).toBe("50")
  })

  test("a new destination costs the sender 1 USDC beside the token", async () => {
    const fake = venue()
    expect(await post(fake, { type: "spotSend", destination: NEW_DEST, token: PURR, amount: "4" })).toEqual(DONE)
    expect(spotOf(fake, OWNER, 1)).toBe("6")
    expect(spotOf(fake, OWNER, 0)).toBe("49")
    expect(spotOf(fake, NEW_DEST, 1)).toBe("4")
    expect(spotOf(fake, NEW_DEST, 0)).toBe("0")
  })

  test("a token the venue does not list, and more than is free, are refused", async () => {
    const fake = venue()
    const unlisted = "NOPE:0x0000000000000000000000000000ffff"
    expect(await post(fake, { type: "spotSend", destination: DEST, token: unlisted, amount: "1" })).toEqual(
      err(UNKNOWN_TOKEN),
    )
    expect(await post(fake, { type: "spotSend", destination: DEST, token: PURR, amount: "11" })).toEqual(
      err(INSUFFICIENT_BALANCE),
    )
    expect(spotOf(fake, OWNER, 1)).toBe("10")
  })
})

describe("the fake exchange takes a sendAsset as the venue does", () => {
  const asset = (changes: Partial<Extract<UserAction, { type: "sendAsset" }>> = {}): UserAction => ({
    type: "sendAsset",
    destination: DEST,
    sourceDex: "spot",
    destinationDex: "",
    token: USDC,
    amount: "10",
    ...changes,
  })

  test("USDC goes from the spot balance to the destination's perp balance, booked as a send", async () => {
    const fake = venue()
    expect(await post(fake, asset())).toEqual(DONE)
    expect(spotOf(fake, OWNER, 0)).toBe("40")
    expect(perpOf(fake, DEST)).toBe("15")
    expect(deltaOf(fake, OWNER).delta).toMatchObject({
      type: "send",
      token: "USDC",
      amount: "10",
      sourceDex: "spot",
      destinationDex: "",
    })
  })

  test("to a spot balance a token goes to the destination's spot balance", async () => {
    const fake = venue()
    expect(await post(fake, asset({ token: PURR, destinationDex: "spot", amount: "3" }))).toEqual(DONE)
    expect(spotOf(fake, OWNER, 1)).toBe("7")
    expect(spotOf(fake, DEST, 1)).toBe("3")
  })

  test("a new destination costs 1 USDC beside the amount, taken from the same USDC", async () => {
    const fake = venue()
    expect(await post(fake, asset({ destination: NEW_DEST }))).toEqual(DONE)
    expect(spotOf(fake, OWNER, 0)).toBe("39")
    expect(perpOf(fake, NEW_DEST)).toBe("10")
    const token = asset({ destination: NEW_DEST, destinationDex: "spot", token: PURR, amount: "1" })
    expect(await post(fake, token)).toEqual(DONE)
    expect(spotOf(fake, OWNER, 0)).toBe("39")
  })

  test("an amount that leaves no room for the opening fee, a token to a perp balance and more than is free are refused", async () => {
    const fake = venue()
    expect(await post(fake, asset({ destination: NEW_DEST, amount: "50" }))).toEqual(err(INSUFFICIENT_BALANCE))
    expect(await post(fake, asset({ token: PURR }))).toEqual(err(NOT_USDC))
    expect(await post(fake, asset({ amount: "51" }))).toEqual(err(INSUFFICIENT_BALANCE))
    expect(fake.testnet.accounts.knows(NEW_DEST)).toBe(false)
  })

  test("a perp balance is the source when sourceDex is empty", async () => {
    const fake = venue()
    expect(await post(fake, asset({ sourceDex: "", destinationDex: "spot" }))).toEqual(DONE)
    expect(perpOf(fake, OWNER)).toBe("90")
    expect(spotOf(fake, DEST, 0)).toBe("10")
  })
})

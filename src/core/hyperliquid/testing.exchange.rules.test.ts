import { afterEach, describe, expect, test } from "bun:test"
import { hyperliquidNetwork } from "../chains/hyperliquid"
import type { UserAction } from "./action"
import { FakeVenue } from "./testing"
import { INSUFFICIENT_BALANCE, UNIFIED_DISABLED } from "./testing.exchange.apply"
import {
  cleanApplyVenues,
  DEST,
  deltaOf,
  DONE,
  err,
  EVM_RECIPIENT,
  perpOf,
  post,
  PURR,
  spotOf,
  USDC,
  venue,
} from "./testing.exchange.apply.testing"
import { readLedger } from "./read.ledger"
import { Venue } from "./venue"
import { OWNER } from "./write.fixtures"

afterEach(cleanApplyVenues)

const withdraw = (sourceDex: "" | "spot", amount: string, domain = 6): UserAction => ({
  type: "sendToEvmWithData",
  amount,
  sourceDex,
  destinationRecipient: EVM_RECIPIENT,
  destinationChainId: domain,
})

describe("the fake exchange takes a usdClassTransfer and a withdrawal as the venue does", () => {
  test("USDC moves between the account's own spot and perp balances, in both directions, booked on the account alone", async () => {
    const fake = venue()
    expect(await post(fake, { type: "usdClassTransfer", amount: "20", toPerp: true })).toEqual(DONE)
    expect([spotOf(fake, OWNER, 0), perpOf(fake, OWNER)]).toEqual(["30", "120"])
    expect(await post(fake, { type: "usdClassTransfer", amount: "70", toPerp: false })).toEqual(DONE)
    expect([spotOf(fake, OWNER, 0), perpOf(fake, OWNER)]).toEqual(["100", "50"])
    expect(await post(fake, { type: "usdClassTransfer", amount: "101", toPerp: true })).toEqual(
      err(INSUFFICIENT_BALANCE),
    )
    expect(deltaOf(fake, OWNER).delta).toMatchObject({ type: "accountClassTransfer", usdc: "20", toPerp: true })
  })

  test("a withdrawal takes the amount from the balance sourceDex names and records its domain and recipient", async () => {
    const fake = venue()
    const nonce = fake.now
    expect(await post(fake, withdraw("", "30"), nonce)).toEqual(DONE)
    expect(await post(fake, withdraw("spot", "20"), nonce + 1)).toEqual(DONE)
    expect([perpOf(fake, OWNER), spotOf(fake, OWNER, 0)]).toEqual(["70", "30"])
    const taken = { signer: OWNER.toLowerCase(), domain: 6, recipient: EVM_RECIPIENT.toLowerCase() }
    expect(fake.testnet.exchange.withdrawals()).toEqual([
      { ...taken, amount: "30", source: "perp", nonce },
      { ...taken, amount: "20", source: "spot", nonce: nonce + 1 },
    ])
    expect(deltaOf(fake, OWNER)).toMatchObject({ time: nonce, delta: { type: "withdraw", usdc: "30", nonce } })
    expect(await post(fake, withdraw("", "71"), nonce + 2)).toEqual(err(INSUFFICIENT_BALANCE))
    expect(fake.testnet.exchange.withdrawals()).toHaveLength(2)
  })
})

describe("the fake exchange holds a move to the rules of the account and the nonce", () => {
  test.each(["unifiedAccount", "portfolioMargin"])(
    "an account in the mode %s may not usdSend, spotSend or usdClassTransfer, and may sendAsset and withdraw",
    async (mode) => {
      const fake = venue()
      fake.testnet.account(OWNER).setMode(mode)
      const refused: UserAction[] = [
        { type: "usdSend", destination: DEST, amount: "1" },
        { type: "spotSend", destination: DEST, token: PURR, amount: "1" },
        { type: "usdClassTransfer", amount: "1", toPerp: true },
      ]
      for (const action of refused) expect(await post(fake, action)).toEqual(err(UNIFIED_DISABLED))
      const asset: UserAction = {
        type: "sendAsset",
        destination: DEST,
        sourceDex: "spot",
        destinationDex: "",
        token: USDC,
        amount: "1",
      }
      for (const action of [asset, withdraw("spot", "1", 3)]) expect(await post(fake, action)).toEqual(DONE)
    },
  )

  test("a nonce it has seen is refused, and so is one outside its window", async () => {
    const fake = venue()
    const nonce = fake.now
    const action: UserAction = { type: "usdSend", destination: DEST, amount: "1" }
    expect(await post(fake, action, nonce)).toEqual(DONE)
    expect(await post(fake, action, nonce)).toEqual(err("Nonce was already used."))
    expect(await post(fake, action, nonce - 2 * 24 * 3_600_000)).toEqual(err("Nonce is too far from the venue's time."))
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([nonce])
  })

  test("a signer the venue does not know, and an action posted to the other network, are an address with no account", async () => {
    const fake = new FakeVenue()
    const action: UserAction = { type: "usdSend", destination: DEST, amount: "1" }
    const answer = (await post(fake, action)) as { status: string; response: string }
    expect(answer.status).toBe("err")
    expect(answer.response).toContain("does not exist")
    fake.testnet.account(OWNER)
    expect(await post(fake, action, fake.now, "mainnet")).toMatchObject({ status: "err" })
  })

  test("the faults of an L1 action work for a move: lost applies it and fails the connection, dropped fails before", async () => {
    const fake = venue()
    const action: UserAction = { type: "usdSend", destination: DEST, amount: "10" }
    fake.injectExchange("testnet", "dropped", { once: true })
    await expect(post(fake, action)).rejects.toThrow()
    expect(perpOf(fake, OWNER)).toBe("100.0")
    fake.injectExchange("testnet", "lost", { once: true })
    await expect(post(fake, action)).rejects.toThrow()
    expect(perpOf(fake, OWNER)).toBe("90")
  })
})

describe("what the fake books of a move is what the read tool's schema reads", () => {
  test("each kind of move shows in the account's ledger with the fields the read names", async () => {
    const fake = venue()
    const nonce = fake.now
    await post(fake, { type: "usdSend", destination: DEST, amount: "1" }, nonce)
    await post(fake, { type: "spotSend", destination: DEST, token: PURR, amount: "2" }, nonce + 1)
    await post(
      fake,
      { type: "sendAsset", destination: DEST, sourceDex: "spot", destinationDex: "", token: USDC, amount: "3" },
      nonce + 2,
    )
    await post(fake, { type: "usdClassTransfer", amount: "4", toPerp: true }, nonce + 3)
    await post(fake, withdraw("", "5"), nonce + 4)

    const venueOf = new Venue(hyperliquidNetwork("testnet"), { fetch: fake.fetch, env: {}, now: () => fake.now })
    const { entries } = await readLedger(venueOf, { address: OWNER, start: "2020-01-01" })

    expect(entries.map((entry) => entry.type)).toEqual([
      "internalTransfer",
      "spotTransfer",
      "send",
      "accountClassTransfer",
      "withdraw",
    ])
    expect(entries[0]).toMatchObject({ usdc: "1", from: OWNER, to: DEST, direction: "out", more: {} })
    expect(entries[1]).toMatchObject({ token: "PURR", amount: "2", from: OWNER, to: DEST, direction: "out" })
    expect(entries[2]).toMatchObject({ token: "USDC", amount: "3", more: { sourceDex: "spot", destinationDex: "" } })
    expect(entries[3]).toMatchObject({ usdc: "4", to_perp: true, direction: "internal" })
    expect(entries[4]).toMatchObject({ usdc: "5", direction: "out", more: { nonce: nonce + 4 } })
  })
})

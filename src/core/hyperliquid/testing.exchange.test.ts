import { afterAll, describe, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { exchangeBodyOf } from "../signer/sign.hyperliquid"
import type { L1Action } from "./action"
import { FakeVenue, NO_SUCH_ORDER } from "./testing"
import { CANCEL, LEVERAGE, OWNER, postTo, signedBy, walletOf } from "./write.fixtures"

const wallet = walletOf()
afterAll(() => rmSync(wallet.stateDir, { recursive: true, force: true }))

const CLOID = "0x0123456789abcdef0123456789abcdef"
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60_000

/** A fake whose testnet knows the owner and holds the open orders 1001 (BTC) and 1002 (ETH, with a client order id). */
function venueWithOrders(): FakeVenue {
  const fake = new FakeVenue()
  fake.testnet
    .account(OWNER)
    .addOpenOrder({ coin: "BTC", side: "B", price: "100", size: "1", oid: 1001 })
    .addOpenOrder({
      coin: "ETH",
      side: "A",
      price: "10",
      size: "2",
      oid: 1002,
      cloid: CLOID.toUpperCase().replace("0X", "0x"),
    })
  return fake
}

async function answerOf(response: Promise<Response>): Promise<unknown> {
  return (await response).json()
}

const SUCCESS = { status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } }

function statuses(...of: unknown[]): unknown {
  return { status: "ok", response: { type: "cancel", data: { statuses: of } } }
}

describe("the fake exchange", () => {
  test("recovers the signer from what was posted and cancels that account's open order", async () => {
    const fake = venueWithOrders()
    const signed = await signedBy(wallet, fake.now)
    const answer = await answerOf(postTo(fake, "testnet", exchangeBodyOf(signed)))

    expect(answer).toEqual(SUCCESS)
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(1)
    expect(fake.testnet.account(OWNER).orderStatusAnswer(1001)).toMatchObject({ order: { status: "canceled" } })
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([fake.now])
    expect(fake.requests.map((request) => [request.network, request.path, request.type])).toEqual([
      ["testnet", "/exchange", "cancel"],
    ])
  })

  test("cancels by client order id, in order, and says what it did not find", async () => {
    const fake = venueWithOrders()
    const byCloid: L1Action = { type: "cancelByCloid", cancels: [{ asset: 1, cloid: CLOID }] }
    const first = await signedBy(wallet, fake.now, { action: byCloid })
    expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(first)))).toEqual(statuses("success"))

    const second = await signedBy(wallet, fake.now + 1, { action: byCloid })
    expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(second)))).toEqual(statuses({ error: NO_SUCH_ORDER }))

    const wrongAsset: L1Action = {
      type: "cancel",
      cancels: [
        { asset: 1, oid: 1001 },
        { asset: 0, oid: 1001 },
      ],
    }
    const third = await signedBy(wallet, fake.now + 2, { action: wrongAsset })
    expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(third)))).toEqual(
      statuses({ error: NO_SUCH_ORDER }, "success"),
    )
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toEqual([])
  })

  test("a body changed after it was signed recovers another address, which the venue does not know", async () => {
    const fake = venueWithOrders()
    const body = exchangeBodyOf(await signedBy(wallet, fake.now))
    for (const changed of [
      { ...body, nonce: body.nonce + 1 },
      { ...body, action: { ...CANCEL, cancels: [] } },
    ]) {
      const answer = (await answerOf(postTo(fake, "testnet", changed))) as { status: string; response: string }
      expect(answer.status).toBe("err")
      expect(answer.response).toMatch(/^User or API Wallet 0x[0-9a-f]{40} does not exist\.$/)
      expect(answer.response.toLowerCase()).not.toContain(OWNER.toLowerCase())
    }
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(2)
  })

  test("a signature made for one network recovers a stranger on the other", async () => {
    const fake = venueWithOrders()
    fake.mainnet.account(OWNER)
    const answer = await answerOf(postTo(fake, "mainnet", exchangeBodyOf(await signedBy(wallet, fake.now))))
    expect(answer).toMatchObject({ status: "err", response: expect.stringContaining("does not exist") })
  })

  test("an account the network does not know does not exist, in lower case", async () => {
    const fake = new FakeVenue()
    const answer = await answerOf(postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now))))
    expect(answer).toEqual({ status: "err", response: `User or API Wallet ${OWNER.toLowerCase()} does not exist.` })
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })

  test("a nonce seen before, outside the window, or an expiry that has passed changes nothing", async () => {
    const fake = venueWithOrders()
    const now = fake.now
    const first = await signedBy(wallet, now)
    expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(first)))).toEqual(SUCCESS)
    const live = now + MINUTE_MS
    const refused = [
      await signedBy(wallet, now, { expiresAfter: live }),
      await signedBy(wallet, now - 2 * DAY_MS, { expiresAfter: live }),
      await signedBy(wallet, now + DAY_MS),
      await signedBy(wallet, now - 10, { expiresAfter: now }),
    ]
    for (const signed of refused) {
      expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(signed)))).toMatchObject({ status: "err" })
    }
    const inside = await signedBy(wallet, now - 2 * DAY_MS + 1, { expiresAfter: live })
    expect(await answerOf(postTo(fake, "testnet", exchangeBodyOf(inside)))).toMatchObject({ status: "ok" })
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([now, now - 2 * DAY_MS + 1])
  })

  test("any other kind of action is refused and uses no nonce", async () => {
    const fake = venueWithOrders()
    const answer = (await answerOf(
      postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now, { action: LEVERAGE }))),
    )) as { status: string; response: string }
    expect(answer.status).toBe("err")
    expect(answer.response).toContain("not supported by the fake")
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })

  test("a body of the wrong shape is 422, one that is not JSON 400, and a GET 405", async () => {
    const fake = venueWithOrders()
    const body = exchangeBodyOf(await signedBy(wallet, fake.now))
    const wrong = [{}, { ...body, nonce: "7" }, { ...body, action: "cancel" }, { ...body, signature: { r: "0x1" } }]
    for (const shape of [...wrong, { ...body, action: { type: "cancel", cancels: [{ a: "x" }] } }]) {
      expect((await postTo(fake, "testnet", shape)).status).toBe(422)
    }
    expect((await postTo(fake, "testnet", "not json")).status).toBe(400)
    const url = "https://api.hyperliquid-testnet.xyz/exchange"
    expect((await fake.fetch(url, { method: "GET" })).status).toBe(405)
  })
})

describe("the fake exchange misbehaving", () => {
  test.each([429, 422, 500])("answers HTTP %i instead, applying nothing", async (status) => {
    const fake = venueWithOrders().injectExchange("testnet", { status })
    const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now)))
    expect(response.status).toBe(status)
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(2)
    expect(fake.testnet.exchange.nonces(OWNER)).toEqual([])
  })

  test("answers a body that is not JSON, or a JSON of its own, instead", async () => {
    const fake = venueWithOrders()
      .injectExchange("testnet", { status: 200, body: "<html>" }, { once: true })
      .injectExchange("testnet", { json: { status: "weird" } }, { once: true })
    const body = exchangeBodyOf(await signedBy(wallet, fake.now))
    expect(await (await postTo(fake, "testnet", body)).text()).toBe("<html>")
    expect(await answerOf(postTo(fake, "testnet", body))).toEqual({ status: "weird" })
    expect(await answerOf(postTo(fake, "testnet", body))).toEqual(SUCCESS)
  })

  test("a fault given once is spent by the next post, and one given plainly stays", async () => {
    const fake = venueWithOrders().injectExchange("testnet", { status: 500 }, { once: true })
    const body = exchangeBodyOf(await signedBy(wallet, fake.now))
    expect((await postTo(fake, "testnet", body)).status).toBe(500)
    expect((await postTo(fake, "testnet", body)).status).toBe(200)

    const always = new FakeVenue().injectExchange("testnet", { status: 429 })
    for (let post = 0; post < 3; post++) expect((await postTo(always, "testnet", body)).status).toBe(429)
    expect(always.requests).toHaveLength(3)
  })

  test("a lost answer applies the action and then fails the connection; a dropped one fails first", async () => {
    const fake = venueWithOrders().injectExchange("testnet", "lost", { once: true })
    const body = exchangeBodyOf(await signedBy(wallet, fake.now))
    await expect(postTo(fake, "testnet", body)).rejects.toThrow("fetch failed")
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(1)

    const dropped = venueWithOrders().injectExchange("testnet", "dropped", { once: true })
    await expect(postTo(dropped, "testnet", body)).rejects.toThrow("fetch failed")
    expect(dropped.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(2)
    expect(dropped.requests).toHaveLength(1)
  })

  test("an applied action may be answered with an error status", async () => {
    const fake = venueWithOrders().injectExchange("testnet", { applied: { status: 500 } }, { once: true })
    const response = await postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now)))
    expect(response.status).toBe(500)
    expect(fake.testnet.account(OWNER).openOrdersAnswer(null)).toHaveLength(1)
  })

  test("a request that is never answered ends with the caller's signal", async () => {
    const fake = venueWithOrders().injectExchange("testnet", "timeout")
    const controller = new AbortController()
    const pending = postTo(fake, "testnet", exchangeBodyOf(await signedBy(wallet, fake.now)), controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })
})

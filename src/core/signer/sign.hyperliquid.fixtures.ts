import type { VenueActionRequest } from "./sign.hyperliquid"

/** The first two accounts of Hardhat's phrase. */
export const ACCOUNT_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
export const ACCOUNT_1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

const NONCE = 1_700_000_000_123

/** An L1 action: a cancel on mainnet, void a minute after its nonce. */
export const L1_REQUEST: VenueActionRequest = {
  network: "mainnet",
  nonce: NONCE,
  expiresAfter: NONCE + 60_000,
  action: { type: "cancel", cancels: [{ asset: 4, oid: 91490942 }] },
}

/** A user-signed action: a USD send on testnet, which takes no expiry. */
export const USER_REQUEST: VenueActionRequest = {
  network: "testnet",
  nonce: NONCE,
  action: { type: "usdSend", destination: ACCOUNT_1, amount: "12.5" },
}

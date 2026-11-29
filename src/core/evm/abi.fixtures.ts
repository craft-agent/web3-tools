/** A contract address the tests treat as verified or not, as each test sets up. */
export const TOKEN_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7"

/** A second contract: an implementation, a beacon or a plain contract. */
export const IMPLEMENTATION_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"

/** A third address, for an admin or a delegate. */
export const ADMIN_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

/** An address that holds no code on the fake chain. */
export const HOLDER_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"

/** The JSON ABI of a small token as a service gives it: a constructor and a fallback to leave out, an error, an event. */
export const TOKEN_ABI = [
  { type: "constructor", inputs: [{ name: "supply", type: "uint256" }], stateMutability: "nonpayable" },
  { type: "fallback", stateMutability: "payable" },
  {
    type: "function",
    name: "transfer",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "freeze",
    inputs: [{ name: "who", type: "address" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "Frozen",
    anonymous: false,
    inputs: [{ indexed: true, name: "who", type: "address" }],
  },
  { type: "error", name: "Denied", inputs: [{ name: "who", type: "address" }] },
]

/** The ABI of an implementation behind a proxy: a function of its own, and `transfer` named differently. */
export const IMPLEMENTATION_ABI = [
  {
    type: "function",
    name: "upgradeNote",
    inputs: [{ name: "note", type: "string" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "transfer",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
]

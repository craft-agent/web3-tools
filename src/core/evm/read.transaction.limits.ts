/** The most receipt logs `transaction` decodes and lists. */
export const MAX_EVENTS = 100

/** The most distinct emitters whose verified ABI a `transaction` looks up; the rest decode from known and guessed names only. */
export const MAX_ABI_LOOKUPS = 6

/** The most tokens whose symbol and decimals a `transaction` reads; the rest are shown in their smallest unit. */
export const MAX_TOKEN_FACTS = 15

/** The most tokens, and the most holders of one token, `balance_changes` lists. */
export const MAX_TOKENS = 50
export const MAX_HOLDERS = 50

/** The most NFT transfers a `transaction` lists. */
export const MAX_NFT_TRANSFERS = 50

/** A version 1 transaction that landed on mainnet: its bytes, and what the node's own record says they hold. */
export type LandedVersionOne = {
  /** What sets it apart from the others. */
  name: string
  slot: number
  /** The transaction as `getBlock` gives it in `base64`. */
  base64: string
  /** How many signatures the node's record lists. */
  signatures: number
  /** The message as `getBlock` gives it in `json`: the instructions' data is base58. */
  message: {
    accountKeys: string[]
    header: { numRequiredSignatures: number; numReadonlySignedAccounts: number; numReadonlyUnsignedAccounts: number }
    recentBlockhash: string
    instructions: { programIdIndex: number; accounts: number[]; data: string }[]
    transactionConfig: {
      priorityFee: number | null
      computeUnitLimit: number | null
      loadedAccountsDataSizeLimit: number | null
      heapSize: number | null
    }
  }
}

/**
 * Version 1 transactions as mainnet holds them, read from a public node in both encodings of the same block: what
 * the decoder makes of the bytes is checked against what the node made of them.
 */
export const LANDED_VERSION_ONE: readonly LandedVersionOne[] = [
  {
    name: "a priority fee, a unit limit and a data limit",
    slot: 478825699,
    base64:
      "gQEAAQ8AAACGzdiprvUa/5xJxK4aPTYx9LwlpJlR4GtH6IdLWz3p9gEDFdDJHmDsx1ozjwr6kwGbz2JscEKkN44R/8D5yvbjL9ZNonkACqX8PIqUl1MyQO9dPxbajwOuTqs7sfypNBF6BQbd9uHudY/eGEJdvORszdq2GvxNg7kNJ/69+SjYoYv80AcAAAAAAADgLgAAAACAAAIDAQABAAAJe2FFYM7Em5OEqvlRz1q2MyLxxVKZYSWSIny9keYUjOWzycik5MtAzsa236swl08VsWR2m7j7iJw9TAHAzMLIAw==",
    signatures: 1,
    message: {
      accountKeys: [
        "2UADLZxxVz8Efte2dR4zWkR4v2dDBwPUrwxEX8ddKiHb",
        "6E45tpQTXKXGJgPbKyj1BkYa6VVeSJYfTbd99n6HXutQ",
        "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      ],
      header: {
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 1,
        numRequiredSignatures: 1,
      },
      recentBlockhash: "A5DgcmSw8pepG9gqgZSdEeom3tPJ6EQbvLpbnscSW99F",
      instructions: [
        {
          programIdIndex: 2,
          accounts: [1, 0, 0],
          data: "A",
        },
      ],
      transactionConfig: {
        priorityFee: 2000,
        computeUnitLimit: 12000,
        loadedAccountsDataSizeLimit: 8388608,
        heapSize: null,
      },
    },
  },
  {
    name: "no priority fee",
    slot: 478825699,
    base64:
      "gQEAAQwAAAASRgkYeIO699e273TQDFbZYfymw/EDCyxU2MY26Gh1iwEDZkLEpPJ1VFdTMH4fPWBR/bna87GQPCRWjNFGYxgFpoN4Uhyxec67hYm1VqLV7JTSSYaC/fm7KvWtZOSRzEFT2gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlgAAAACAAAACAgwAAAECAAAAfEg2AAAAAAA6t6JSmPN/+4FiwtB0ygwPvrWOqUHc6lXqWJfaqqVc+ehXNPVCTrhdj+qVQiSpZ5x3zgeJGqXTJWsicilb0+gF",
    signatures: 1,
    message: {
      accountKeys: [
        "7tBdqzqXM5PtZYJ1ECzJsc3j3PNYEq7eBrjQKQmHj42E",
        "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
        "11111111111111111111111111111111",
      ],
      header: {
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 1,
        numRequiredSignatures: 1,
      },
      recentBlockhash: "2ELH9KvKSLjSKKQSUxJq7UHGSVUosMtAmd9xE5J9mVTx",
      instructions: [
        {
          programIdIndex: 2,
          accounts: [0, 1],
          data: "3Bxs4MeMNgy44LZm",
        },
      ],
      transactionConfig: {
        priorityFee: null,
        computeUnitLimit: 150,
        loadedAccountsDataSizeLimit: 32768,
        heapSize: null,
      },
    },
  },
  {
    name: "a heap size",
    slot: 478825699,
    base64:
      "gQEAAR8AAABlVXDNfekJ0RkHqnNEFtb2XlGqIzzMS2sA/FcuA31T8QEDaKLdQ+LwfDvX9PJ4Uj+1MDLhFU1YcLoOdlBRwcItglvyyHeIvEHlnUg8fuAqXSjUT4UTmj04WFjKgCbdQYPkAgv4/JLU3rMUWgjuC2u6N5eRRt1SZoMgKa8hW58VBcyaKgAAAAAAAACUAAAAQKgCAACAAAACAh0AAAE3ADsvOiU7AAAA40yKHAAAAAABKwDD7LnWO3ZGvnd1Q8OG1f5lQSknaNjjzBM63TPrPIHxr1pqo0kXz4vXPvXATmLmWsNjBXTNbHiNJX757H9ljw81dMOgv1AxSQA=",
    signatures: 1,
    message: {
      accountKeys: [
        "83TSSS7qojPowqrrvH23mCrhEJjnJG2ygaf7FEq9ZgKC",
        "HLixVmXdBqzP1sXT9au4BHcvUjDgx5ev16cEJdd9tUSM",
        "ojh19ojaKduoJZuaJADhcVGp4xt1TcdAvZmpVsCorch",
      ],
      header: {
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 1,
        numRequiredSignatures: 1,
      },
      recentBlockhash: "7pZk1m4Bn3ExdH9h1wjNu97D5AdgovR6Z4HQbCqL9FbN",
      instructions: [
        {
          programIdIndex: 2,
          accounts: [0, 1],
          data: "3VpVcRAjpNeNwsdiQhkSiK8m5Ye95KcfW9iBzCsw",
        },
      ],
      transactionConfig: {
        priorityFee: 42,
        computeUnitLimit: 148,
        loadedAccountsDataSizeLimit: 174144,
        heapSize: 32768,
      },
    },
  },
  {
    name: "two instructions",
    slot: 478825698,
    base64:
      "gQEAAQ8AAABTra1BQG9/ogip92VFzF0oAJHZ32JlTGtHoGqnllqEWQIEzSciDVD9RBcfJ4lpStd9ABEHjUicupuONgUv2+onoK0cd/aCna60+INTQjvOFdgWa8uARVcGp7qAHrRKWRz8M7+XG1kQi1uFoE+wk/HiG04/1MTI9IfdCblXUnafDdjDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFgCAAAAAAAEAwIMAAMCDAAAAQIAAAAAwusLAAAAAAACAgAAAOgDAAAAAAAAUxGsN7yHtmv7JQXPC96VBvpEpymMg+bZPr3v624vIx0zZxYk7QvwL/gSD/ptTH70QdX5F1V2nlQungAWuaUqBg==",
    signatures: 1,
    message: {
      accountKeys: [
        "EoqBsgJrJ65hFmEyvbp7QmSvG86J9fWadbJU3HPD52wn",
        "2v8WfDiEmT27sHEYP5DaMKoPFeHmrVHmorZrXgTPUCJv",
        "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
        "11111111111111111111111111111111",
      ],
      header: {
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 1,
        numRequiredSignatures: 1,
      },
      recentBlockhash: "6deSVbmitRqNymEaQD1Njkz12qRv6TKNuVgptkBJQmgk",
      instructions: [
        {
          programIdIndex: 3,
          accounts: [0, 1],
          data: "3Bxs3zz3fjzUYuEP",
        },
        {
          programIdIndex: 3,
          accounts: [0, 2],
          data: "3Bxs4ffTu9T19DNF",
        },
      ],
      transactionConfig: {
        priorityFee: 0,
        computeUnitLimit: 600,
        loadedAccountsDataSizeLimit: 67108864,
        heapSize: null,
      },
    },
  },
  {
    name: "two signatures, over 1232 bytes",
    slot: 478825698,
    base64:
      "gQIADA8AAABTra1BQG9/ogip92VFzF0oAJHZ32JlTGtHoGqnllqEWQMZHHf2gp2utPiDU0I7zhXYFmvLgEVXBqe6gB60Slkc/DPgLYh9K+xK1eC8gfQAZm5t6XX1NiUajT5yCpa8F5dxPyAC3mVlZ2dBTx/V4ZWgczTccIHLgwb763vb8pTjdboYIL2UHVw9SWF0YAoOAiPXgs5PvdBNvmcUr6HFgBj8+bdE/B94+Uoz0JCcXmtfsCFXCtjbrY3o/bPSDtHNmeuOTkmUmxGqcmfM3/N4jqrl8nHxqTObe0EGhj0qwZMkMlwoSqYCKF3M9t8Q33fOTn+V/MwUUe3rnGk0djcqmVKDPyZgM0S/cgfyYZYHQK3U0GIxlOktFzpqDaG+EZv9o51L3KKLX9JqtHmmqcxsv2sLI+thiFo3HgEgrKkTvu89E4p4t93Oyd4yOYuzdSD+2M0L86KIYtxG9hxPJ7wp7ZqBi0TDjgluyPYe9YhbOGld1hJ8Guy253GjqLxBjGkARDXNvAUq5den2qckpuqwpylUkYVa1KBnFmBnTE4DRVmAPWWjBzL9nyp5EM11DxKuov7NV+1wON5M7+JP2d51Sx/+isgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACtrqJ9s8bz0E5c8KICnwPjOY8IU5Xv7+8XH8ZK+BdBOicID4P1mPRtxMdyU39d5NhPuD5JhDlOwP5TdENPmV06hl5p7g9UgMq89mNX5NwvGNWNRcHqdIn7NyPZeTxypgFW4PaTZlrPRNsVaL8XW6pRicuX9dL/O2VdK7b9bRiwb5q0pPGVjcCpyUw/tywHmVhD7aSF46JPEMaTmfgZlA+MlyWPTiSJ8bs9ECkUjg2DC1oTmdr/EIQEjnvY2+n4WazxNusB/BxOiD0jyLWESrWaN/Zq3VfF6aw7U+BZ01xk+gkRpUhjQS1jH04HhwMpbANfDRMzoNnIg41ztxD+bi0MNf+pBVqOVo2o97wHVhUnTPHJLKQfQACcUWqkFMJ8cAbd9uHudY/eGEJdvORszdq2GvxNg7kNJ/69+SjYoYv8BsXBzmONJWfSZGiwXrlR0aKNzG4SNIK1xnUUl3DmK/IdAAAAAAAAAGVPBAAAAAAEERC3ABMHAQAREhoAARgGBxAADRcTCw4ICQUUEdaQTOxfizG0HwAAAEhPVyBJUyBUSElTIE5PVCBNVUxUSU1JTEwgV0hBVD8GAAAAU0lOR1JBXAAAAGh0dHBzOi8vcHVtcC5teXBpbmF0YS5jbG91ZC9pcGZzL2JhZmtyZWllb2xydWgza3Rqb253aWRwbncyYTNscmlreGFjemxieG1zdnJzcXBrYjVjd2NzaG5wZ3ltHHf2gp2utPiDU0I7zhXYFmvLgEVXBqe6gB60Slkc/DMAAAAMAAENFxMBEAoBBgcMAA0XAxQRFQISFg8EZgY9EgHa6+oFHBLWDgAAAKrnHQAAAAAAAQExkxDsB2OdAoS+2rUtwlBcQQykWj/45EXNtaw7WZwX8mGbdHzJF9LH2MZEQEER5yP5G7DsWCT8ctYZHt/HXYcNBuXrYCJzjo18NFFg9gfQDVFa+/xG5yU1jIjGdp1bLjbEosJ1BNzg139fLVyNOUGDG9T2f0LcfsLQCM0hxmNzBg==",
    signatures: 2,
    message: {
      accountKeys: [
        "2v8WfDiEmT27sHEYP5DaMKoPFeHmrVHmorZrXgTPUCJv",
        "G66bTQTZdxwgY9t8WT1Jx8CWh1W3xpmytyRbTKgipump",
        "39xaqjTb1SoBQetLKjohqZvA3qhj8917ZRVeGhWsRC5d",
        "3CoiDPZbJyQbtwNczB8ihVmHuStuJg4ERzpxYJ4sunsp",
        "5eHhjP8JaYkz83CWwvGU2uMUXefd3AazWGx4gpcuEEYD",
        "5xEBzqBkw4sasBddiJ7dxgeLNqz2U6QRgBsuA3gGZHCT",
        "62PzKk3Zvj9s16xGjK5i3CLU9iky4HK3RVYb8vf3wdPB",
        "7UXUuac4RH7jdEAPBJxuWfNCcy4MGJ91qXmKbC9TAQSo",
        "BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s",
        "DNjn3VsDJGkFomwKanbTfCi3B78y523ER7b1hWxUjZ4w",
        "EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm",
        "MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e",
        "V6x7u964MPgkUcymwAMKQYLAB9iSkiyjXp4qqffs9pK",
        "11111111111111111111111111111111",
        "13ec7XdrjF3h3YcqBTFDSReRcUFwbCnJaAQspM4j6DDJ",
        "4v1Adp1Zxs1gF3sohjXzKv5DvGVqmEXHT2bVvZ7oY7xQ",
        "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf",
        "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
        "8Wf5TiAheLUqBrKXeYg2JtAFFMWtKdG2BSFgqUcPVwTt",
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        "Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1",
        "Hq2wp8uJ9jCPsYgNHex8RtqdvMPfVGoYwjvF1ATiwn2Y",
        "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ",
        "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
        "TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM",
      ],
      header: {
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 12,
        numRequiredSignatures: 2,
      },
      recentBlockhash: "6deSVbmitRqNymEaQD1Njkz12qRv6TKNuVgptkBJQmgk",
      instructions: [
        {
          programIdIndex: 17,
          accounts: [1, 24, 6, 7, 16, 0, 13, 23, 19, 11, 14, 8, 9, 5, 20, 17],
          data: "bVGMbCzVp3Hfb5DKv5dMfquVDVTgUeSudJAau4NXaCTntEbhvUQ4LyVxH1CkXwE2voQM5kVTYMmTveRGR19fMVq67XXuUyWXjAXooBBsT1ob9EbWbqi9N63wrJobDH1dxiLVvbdZrzvdsLamoUrcfSdQw8P55qAvdw5T1ocAZpopTFEMw8ncpaTpYS4zsnJpBE8Yt9L1ZHNk1GJgyQiTHA6YQFFgrhQm25Fj5W7FszFhDNBBG3VCVS6Hvf",
        },
        {
          programIdIndex: 19,
          accounts: [0, 12, 0, 1, 13, 23, 19],
          data: "2",
        },
        {
          programIdIndex: 17,
          accounts: [16, 10, 1, 6, 7, 12, 0, 13, 23, 3, 20, 17, 21, 2, 18, 22, 15, 4],
          data: "48CS5rNxJb96ngMoaEk7W5xdWFW8wTxxwcnc",
        },
      ],
      transactionConfig: {
        priorityFee: 29,
        computeUnitLimit: 282469,
        loadedAccountsDataSizeLimit: 67108864,
        heapSize: null,
      },
    },
  },
]

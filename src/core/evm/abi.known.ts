import { itemSelector, itemTopic, parseSignature } from "./abi.signature"
import type { AbiItem } from "./abi.types"

/** An item of a standard interface the package knows, whatever contract it is called on. */
export type KnownItem = { item: AbiItem; source: "known" }

const ERC20 = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
  "function transferFrom(address from, address to, uint256 value) returns (bool)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]

const ERC2612 = [
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function nonces(address owner) view returns (uint256)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
]

const ERC721 = [
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function setApprovalForAll(address operator, bool approved)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function supportsInterface(bytes4 interfaceId) view returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
  "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
]

const ERC1155 = [
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function balanceOfBatch(address[] accounts, uint256[] ids) view returns (uint256[])",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)",
  "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] values, bytes data)",
  "function uri(uint256 id) view returns (string)",
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
  "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)",
  "event URI(string value, uint256 indexed id)",
]

const WETH = [
  "function deposit() payable",
  "function withdraw(uint256 wad)",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)",
]

const MULTICALL3 = [
  "function aggregate((address target, bytes callData)[] calls) payable returns (uint256 blockNumber, bytes[] returnData)",
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
  "function aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
  "function blockAndAggregate((address target, bytes callData)[] calls) payable returns (uint256 blockNumber, bytes32 blockHash, (bool success, bytes returnData)[] returnData)",
  "function tryBlockAndAggregate(bool requireSuccess, (address target, bytes callData)[] calls) payable returns (uint256 blockNumber, bytes32 blockHash, (bool success, bytes returnData)[] returnData)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
  "function getBlockNumber() view returns (uint256 blockNumber)",
  "function getChainId() view returns (uint256 chainid)",
]

const OWNABLE = [
  "function owner() view returns (address)",
  "function transferOwnership(address newOwner)",
  "function renounceOwnership()",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
]

const ACCESS_CONTROL = [
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function getRoleAdmin(bytes32 role) view returns (bytes32)",
  "function grantRole(bytes32 role, address account)",
  "function revokeRole(bytes32 role, address account)",
  "function renounceRole(bytes32 role, address callerConfirmation)",
  "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
  "event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole)",
]

const PAUSABLE = [
  "function paused() view returns (bool)",
  "event Paused(address account)",
  "event Unpaused(address account)",
]

const PROXY_EVENTS = [
  "event Upgraded(address indexed implementation)",
  "event AdminChanged(address previousAdmin, address newAdmin)",
  "event BeaconUpgraded(address indexed beacon)",
]

const PERMIT2 = [
  "event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)",
]

/**
 * The functions and events of the standards every contract may follow: ERC-20 (and EIP-2612), ERC-721, ERC-1155,
 * WETH, Multicall3, Ownable, AccessControl, Pausable, the proxy events and Permit2's `Approval`. A selector two
 * standards share (`approve(address,uint256)`, `transferFrom`) is named as the first of them, ERC-20; an event two
 * standards share is told apart by its number of indexed fields, which a log's topics give.
 */
export const KNOWN_ABI: readonly KnownItem[] = [
  ...ERC20,
  ...ERC2612,
  ...ERC721,
  ...ERC1155,
  ...WETH,
  ...MULTICALL3,
  ...OWNABLE,
  ...ACCESS_CONTROL,
  ...PAUSABLE,
  ...PROXY_EVENTS,
  ...PERMIT2,
].map((signature) => ({ item: parseSignature(signature), source: "known" as const }))

const FUNCTIONS = new Map<string, AbiItem>()
const EVENTS = new Map<string, AbiItem[]>()

for (const { item } of KNOWN_ABI) {
  if (item.type === "event") {
    const topic = itemTopic(item)
    const same = EVENTS.get(topic) ?? []
    const indexed = item.inputs.filter((param) => param.indexed).length
    if (!same.some((held) => held.inputs.filter((param) => param.indexed).length === indexed)) same.push(item)
    EVENTS.set(topic, same)
  } else {
    const selector = itemSelector(item)
    if (!FUNCTIONS.has(selector)) FUNCTIONS.set(selector, item)
  }
}

/** The known function whose selector is `selector` (`0x` and 8 hex digits, lower case), if any. */
export function knownFunction(selector: string): AbiItem | undefined {
  return FUNCTIONS.get(selector)
}

/** The known events whose first topic is `topic` (`0x` and 64 hex digits, lower case): one for each number of indexed fields. */
export function knownEvents(topic: string): readonly AbiItem[] {
  return EVENTS.get(topic) ?? []
}

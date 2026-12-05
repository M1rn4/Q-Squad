import { parseAbi } from 'viem';

export const resolverAbi = parseAbi([
  'function data(bytes32 node, string key) view returns (bytes)',
  'function text(bytes32 node, string key) view returns (string)',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
  'function setText(bytes32 node, string key, string value)',
  'function multicall(bytes[] calls) returns (bytes[])',
]);
export const universalAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes result, address resolver)']);
export const identityAbi = parseAbi([
  'error ERC721NonexistentToken(uint256 tokenId)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
]);
export const signatureAbi = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)']);

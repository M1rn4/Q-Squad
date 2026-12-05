
import { decodeAbiParameters, encodeAbiParameters, erc20Abi, keccak256, parseEventLogs, toBytes } from 'viem';
import {
  EngineBlox, GuardController, RuntimeRBAC, MetaTransactionSigner, TxAction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GUARD, GUARD_CONTROLLER_OPERATION_TYPES, GuardConfigActionType,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC, RUNTIME_RBAC_OPERATION_TYPES, RoleConfigActionType,
  encodeAddTargetToWhitelist, encodeRegisterFunction, guardConfigBatchExecutionParams,
  encodeCreateRole, encodeAddWallet, encodeRevokeWallet, encodeAddFunctionToRole, encodeRemoveFunctionFromRole,
  roleConfigBatchExecutionParams, resolveHandlerForSelectors,
  metaTxDeadlineFor, readInnerOutcomes, txIdFromReceipt, explainError, txStatusName, txActionName,
} from '@bloxchain/sdk';
import { ALL_ERROR_ABI, basicAccountAbi } from '@bloxchain/sdk/abi';

export const TRANSFER_SIGNATURE = 'transfer(address,uint256)';
export const TRANSFER_SELECTOR = EngineBlox.ERC20_TRANSFER_SELECTOR;
export const ERC20_TRANSFER_OPERATION = keccak256(toBytes('ERC20_TRANSFER'));
export const DEFAULT_AGENT_ROLE = 'PAYOUT_AGENT';
export const roleHashOf = name => keccak256(toBytes(name));

const A = TxAction;
const ALL_ACTIONS = Object.values(A);
const TRANSFER_ARGS = [{ type: 'address' }, { type: 'uint256' }];
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const chainOf = ctx => {
  const chain = ctx.chain ?? ctx.publicClient.chain;
  if (!chain) throw new Error('treasury: pass ctx.chain or a publicClient created with a chain');
  return chain;
};
const transferParams = (to, amount) => encodeAbiParameters(TRANSFER_ARGS, [to, amount]);
const bitmapOf = actions => actions.reduce((bits, action) => bits | (1 << action), 0);
const actionsOf = bitmap => ALL_ACTIONS.filter(action => Number(bitmap) & (1 << action));
const roleInfo = raw => Array.isArray(raw)
  ? { roleName: raw[0], roleHash: raw[1], maxWallets: raw[2], walletCount: raw[3], isProtected: raw[4] } : raw;
const balanceOf = (ctx, holder, token = ctx.token) =>
  ctx.publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [holder] });

const GAS = { payout: 450_000n, request: 550_000n, cancel: 250_000n, batchBase: 600_000n, batchPerAction: 450_000n, attempt: 400_000n };
async function gasFor(ctx, { wallet, functionName, args, floor, gas }) {
  if (gas !== undefined) return BigInt(gas);
  let limit = floor;
  try {
    const estimate = await ctx.publicClient.estimateContractGas({ address: ctx.account, abi: basicAccountAbi, functionName, args, account: wallet.account });
    if (estimate * 3n / 2n > limit) limit = estimate * 3n / 2n;
  } catch {  }
  return ctx.maxTxGas && limit > BigInt(ctx.maxTxGas) ? BigInt(ctx.maxTxGas) : limit;
}
export const DEFAULT_INNER_GAS_LIMIT = 150_000n;

export function desiredGrants(agentRole, { ownerCanRequest = false } = {}) {
  return [
    { role: agentRole, selector: TRANSFER_SELECTOR, actions: [A.EXECUTE_TIME_DELAY_REQUEST] },
    { role: agentRole, selector: GUARD.EXECUTE_WITH_TIMELOCK_SELECTOR, actions: [A.EXECUTE_TIME_DELAY_REQUEST] },
    { role: EngineBlox.OWNER_ROLE, selector: TRANSFER_SELECTOR, actions: [...(ownerCanRequest ? [A.EXECUTE_TIME_DELAY_REQUEST] : []),
      A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE, A.SIGN_META_APPROVE, A.SIGN_META_CANCEL] },
    { role: EngineBlox.BROADCASTER_ROLE, selector: TRANSFER_SELECTOR, actions: [A.EXECUTE_META_REQUEST_AND_APPROVE, A.EXECUTE_META_APPROVE, A.EXECUTE_META_CANCEL] },
  ];
}

function summarize(ctx, receipt) {
  const inner = readInnerOutcomes(receipt, { address: ctx.account, abi: ALL_ERROR_ABI }).map(outcome => ({
    txId: outcome.txId.toString(), status: outcome.statusName, target: outcome.target, selector: outcome.functionHash,
    result: outcome.result, error: outcome.failure?.errorName, errorSelector: outcome.failure?.selector,
  }));
  const txId = txIdFromReceipt(receipt, { address: ctx.account });
  const summary = { hash: receipt.transactionHash, status: receipt.status, blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(), txId: txId?.toString(), inner };
  return Object.defineProperty(summary, 'receipt', { value: receipt, enumerable: false });
}

function requireInner(summary, expected, label) {
  if (summary.status !== 'success') throw Object.assign(new Error(`${label}: outer transaction ${summary.hash} reverted (gas used ${summary.gasUsed})`), { summary });
  if (!summary.inner.some(row => row.status === expected) || summary.inner.some(row => row.status === 'FAILED')) {
    const failed = summary.inner.find(row => row.status === 'FAILED');
    throw Object.assign(new Error(`${label}: inner status is not ${expected} in ${summary.hash}` +
      (failed ? ` (FAILED${failed.error ? `: ${failed.error}` : ', empty revert data: the target reverted without a reason or the inner call ran out of gas'})` : '')), { summary });
  }
  return summary;
}

const wait = (ctx, hash) => ctx.publicClient.waitForTransactionReceipt({ hash, confirmations: ctx.confirmations ?? 1, timeout: ctx.receiptTimeout ?? 180_000 });

export async function signOwnerMetaTx(ctx, { ownerWallet, handlerSelector, action, tx, txId, ttlSeconds = 900n, maxGasPrice = 0n }) {
  const chain = chainOf(ctx);
  const owner = ownerWallet.account.address;
  const view = new GuardController(ctx.publicClient, ownerWallet, ctx.account, chain);
  const params = await view.createMetaTxParams(ctx.account, handlerSelector, action, await metaTxDeadlineFor(ctx.publicClient, ttlSeconds), maxGasPrice, owner);
  const signer = new MetaTransactionSigner(ctx.publicClient, ownerWallet, ctx.account, chain);
  const unsigned = txId === undefined
    ? await signer.createUnsignedMetaTransactionForNew({ requester: owner, value: 0n, gasLimit: 0n, ...tx }, params)
    : await signer.createUnsignedMetaTransactionForExisting(BigInt(txId), params);
  return signer.signMetaTransactionWithWallet(unsigned);
}

export async function relayMetaTx(ctx, { broadcasterWallet, method, metaTx, gas, gasFloor = GAS.payout + DEFAULT_INNER_GAS_LIMIT }) {
  const Wrapper = method === 'roleConfigBatchRequestAndApprove' ? RuntimeRBAC : GuardController;
  const relayer = new Wrapper(ctx.publicClient, broadcasterWallet, ctx.account, chainOf(ctx));
  const limit = await gasFor(ctx, { wallet: broadcasterWallet, functionName: method, args: [metaTx], floor: gasFloor, gas });
  const sent = await relayer[method](metaTx, { from: broadcasterWallet.account.address, gas: limit });
  return summarize(ctx, await wait(ctx, sent.hash));
}

async function readState(ctx, reader, agentRole) {
  const [roles, functions] = await Promise.all([reader.getSupportedRoles(), reader.getSupportedFunctions()]);
  const hasSchema = functions.some(selector => same(selector, TRANSFER_SELECTOR));
  const whitelist = hasSchema ? await reader.getFunctionWhitelistTargets(TRANSFER_SELECTOR) : [];
  const roleExists = roles.some(role => same(role, agentRole));
  const grants = new Map();
  for (const role of new Set([EngineBlox.OWNER_ROLE, EngineBlox.BROADCASTER_ROLE, ...(roleExists ? [agentRole] : [])])) {
    grants.set(role, await reader.getActiveRolePermissions(role));
  }
  const agentInfo = roleExists ? roleInfo(await reader.getRole(agentRole)) : null;
  const agentWallets = roleExists ? await reader.getAuthorizedWallets(agentRole) : [];
  return { hasSchema, whitelist, roleExists, grants, agentInfo, agentWallets };
}

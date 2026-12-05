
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

export async function planTreasury(ctx, { agent, roleName = DEFAULT_AGENT_ROLE, maxAgentWallets = 1n, ownerCanRequest = false, readAs } = {}) {
  const chain = chainOf(ctx);
  const sender = readAs ?? await ctx.publicClient.readContract({ address: ctx.account, abi: basicAccountAbi, functionName: 'owner' });
  const reader = new GuardController(ctx.publicClient, undefined, ctx.account, chain, sender);
  const agentRole = roleHashOf(roleName);
  const state = await readState(ctx, reader, agentRole);
  const guard = [], role = [];
  if (!state.hasSchema) {
    guard.push({ label: `REGISTER_FUNCTION ${TRANSFER_SIGNATURE}`, actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(ctx.publicClient, ctx.account, TRANSFER_SIGNATURE, 'ERC20_TRANSFER', ALL_ACTIONS) });
  }
  if (!state.whitelist.some(target => same(target, ctx.token))) {
    guard.push({ label: `ADD_TARGET_TO_WHITELIST ${ctx.token}`, actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(ctx.publicClient, ctx.account, TRANSFER_SELECTOR, ctx.token) });
  }
  if (!state.roleExists) {
    role.push({ label: `CREATE_ROLE ${roleName}`, actionType: RoleConfigActionType.CREATE_ROLE,
      data: encodeCreateRole(ctx.publicClient, ctx.account, roleName, BigInt(maxAgentWallets)) });
  }
  if (agent && !state.agentWallets.some(wallet => same(wallet, agent))) {
    const full = state.agentInfo && BigInt(state.agentWallets.length) >= BigInt(state.agentInfo.maxWallets);
    if (full) for (const wallet of state.agentWallets) {
      role.push({ label: `REVOKE_WALLET ${wallet}`, actionType: RoleConfigActionType.REVOKE_WALLET,
        data: encodeRevokeWallet(ctx.publicClient, ctx.account, agentRole, wallet) });
    }
    role.push({ label: `ADD_WALLET ${agent}`, actionType: RoleConfigActionType.ADD_WALLET,
      data: encodeAddWallet(ctx.publicClient, ctx.account, agentRole, agent) });
  }
  for (const grant of desiredGrants(agentRole, { ownerCanRequest })) {
    const wanted = bitmapOf(grant.actions);
    const current = (state.grants.get(grant.role) ?? []).find(row => same(row.functionSelector, grant.selector));
    const held = current ? Number(current.grantedActionsBitmap) : 0;
    if ((held & wanted) === wanted) continue;
    if (current) {
      role.push({ label: `REMOVE_FUNCTION_FROM_ROLE ${grant.selector}`, actionType: RoleConfigActionType.REMOVE_FUNCTION_FROM_ROLE,
        data: encodeRemoveFunctionFromRole(ctx.publicClient, ctx.account, grant.role, grant.selector) });
    }
    const handlerForSelectors = state.hasSchema || !same(grant.selector, TRANSFER_SELECTOR)
      ? await resolveHandlerForSelectors(reader, grant.selector) : [TRANSFER_SELECTOR];
    role.push({ label: `ADD_FUNCTION_TO_ROLE ${grant.selector} [${actionsOf(held | wanted).map(txActionName).join(',')}]`,
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(ctx.publicClient, ctx.account, grant.role, { functionSelector: grant.selector, grantedActionsBitmap: held | wanted, handlerForSelectors }) });
  }
  return { agentRole, roleName, guard, role };
}

export async function configureTreasury(ctx, { ownerWallet, broadcasterWallet, agent, roleName = DEFAULT_AGENT_ROLE, maxAgentWallets = 1n,
  ownerCanRequest = false, batchSize = 3, gasPerBatch, dryRun = false } = {}) {
  const open = new GuardController(ctx.publicClient, undefined, ctx.account, chainOf(ctx));
  const [owner, broadcasters] = await Promise.all([open.owner(), open.getBroadcasters()]);
  if (!same(owner, ownerWallet.account.address)) throw new Error(`treasury: ${ownerWallet.account.address} is not the account owner (${owner})`);
  if (!broadcasters.some(wallet => same(wallet, broadcasterWallet.account.address))) throw new Error(`treasury: ${broadcasterWallet.account.address} is not a broadcaster of the account`);
  const options = { agent, roleName, maxAgentWallets, ownerCanRequest, readAs: owner };
  const plan = await planTreasury(ctx, options);
  const batches = [];
  for (const [kind, actions] of [['guard', plan.guard], ['role', plan.role]]) {
    for (let i = 0; i < actions.length; i += batchSize) batches.push({ kind, actions: actions.slice(i, i + batchSize) });
  }
  const result = { agentRole: plan.agentRole, roleName, planned: batches.map(batch => ({ kind: batch.kind, actions: batch.actions.map(action => action.label) })), txs: [] };
  if (dryRun) return result;
  try { for (const batch of batches) {
    const guard = batch.kind === 'guard';
    const actions = batch.actions.map(({ actionType, data }) => ({ actionType, data }));
    const metaTx = await signOwnerMetaTx(ctx, { ownerWallet, action: A.SIGN_META_REQUEST_AND_APPROVE,
      handlerSelector: guard ? GUARD.GUARD_CONFIG_BATCH_META_SELECTOR : RBAC.ROLE_CONFIG_BATCH_META_SELECTOR,
      tx: { target: ctx.account, gasLimit: 0n,
        operationType: guard ? GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH : RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
        executionSelector: guard ? GUARD.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR : RBAC.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
        executionParams: guard ? guardConfigBatchExecutionParams(ctx.publicClient, ctx.account, actions) : roleConfigBatchExecutionParams(ctx.publicClient, ctx.account, actions) } });
    const summary = await relayMetaTx(ctx, { broadcasterWallet, metaTx,
      method: guard ? 'guardConfigBatchRequestAndApprove' : 'roleConfigBatchRequestAndApprove',
      gas: gasPerBatch, gasFloor: GAS.batchBase + GAS.batchPerAction * BigInt(actions.length) });
    result.txs.push({ kind: batch.kind, actions: batch.actions.map(action => action.label), ...summary });
    requireInner(summary, 'COMPLETED', `${batch.kind} config batch`);
  } } catch (error) { throw Object.assign(error, { partial: result }); }
  const remaining = await planTreasury(ctx, options);
  if (remaining.guard.length || remaining.role.length) throw new Error(`treasury policy incomplete after setup: ${[...remaining.guard, ...remaining.role].map(action => action.label).join('; ')}`);
  return result;
}

function transferEvidence(ctx, receipt, to, amount) {
  const logs = parseEventLogs({ abi: erc20Abi, logs: receipt.logs, eventName: 'Transfer' });
  return logs.some(log => same(log.address, ctx.token) && same(log.args.from, ctx.account) && same(log.args.to, to) && log.args.value === amount);
}

async function settlePayout(ctx, summary, { to, amount, before, label }) {
  requireInner(summary, 'COMPLETED', label);
  if (!transferEvidence(ctx, summary.receipt, to, amount)) throw new Error(`${label}: no matching ERC-20 Transfer log in ${summary.hash}`);
  const returned = summary.inner.find(row => row.status === 'COMPLETED')?.result;
  if (returned && returned !== '0x' && BigInt(returned) === 0n) throw new Error(`${label}: token returned false`);
  const after = { account: await balanceOf(ctx, ctx.account), recipient: await balanceOf(ctx, to) };
  return { ...summary, to, amount: amount.toString(),
    balances: { accountBefore: before.account.toString(), accountAfter: after.account.toString(), recipientBefore: before.recipient.toString(), recipientAfter: after.recipient.toString() } };
}

export async function payoutWithOwnerMetaTx(ctx, { ownerWallet, broadcasterWallet, to, amount, innerGasLimit = DEFAULT_INNER_GAS_LIMIT, gas, ttlSeconds }) {
  const before = { account: await balanceOf(ctx, ctx.account), recipient: await balanceOf(ctx, to) };
  if (before.account < amount) throw new Error(`owner meta-tx payout: account holds ${before.account} of ${ctx.token}, needs ${amount}`);
  const metaTx = await signOwnerMetaTx(ctx, { ownerWallet, ttlSeconds, action: A.SIGN_META_REQUEST_AND_APPROVE,
    handlerSelector: GUARD.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
    tx: { target: ctx.token, gasLimit: innerGasLimit, operationType: ERC20_TRANSFER_OPERATION, executionSelector: TRANSFER_SELECTOR, executionParams: transferParams(to, amount) } });
  const summary = await relayMetaTx(ctx, { broadcasterWallet, metaTx, method: 'requestAndApproveExecution', gas, gasFloor: GAS.payout + innerGasLimit });
  return settlePayout(ctx, summary, { to, amount, before, label: 'owner meta-tx payout' });
}

const describeRecord = record => {
  const [to, amount] = same(record.params.executionSelector, TRANSFER_SELECTOR) ? decodeAbiParameters(TRANSFER_ARGS, record.params.executionParams) : [];
  return { txId: record.txId.toString(), status: txStatusName(record.status), requester: record.params.requester, target: record.params.target,
    selector: record.params.executionSelector, to, amount: amount?.toString(), releaseTime: record.releaseTime.toString(),
    releaseTimeIso: new Date(Number(record.releaseTime) * 1000).toISOString() };
};

export async function readPayout(ctx, txId, readAs) {
  const reader = new GuardController(ctx.publicClient, undefined, ctx.account, chainOf(ctx), readAs);
  return describeRecord(await reader.getTransaction(BigInt(txId)));
}

export async function requestPayout(ctx, { agentWallet, to, amount, innerGasLimit = DEFAULT_INNER_GAS_LIMIT, gas }) {
  const agent = agentWallet.account.address;
  const guard = new GuardController(ctx.publicClient, agentWallet, ctx.account, chainOf(ctx));
  const args = [ctx.token, 0n, TRANSFER_SELECTOR, transferParams(to, amount), innerGasLimit, ERC20_TRANSFER_OPERATION];
  const limit = await gasFor(ctx, { wallet: agentWallet, functionName: 'executeWithTimeLock', args, floor: GAS.request, gas });
  const sent = await guard.executeWithTimeLock(...args, { from: agent, gas: limit });
  const summary = summarize(ctx, await wait(ctx, sent.hash));
  if (summary.status !== 'success' || summary.txId === undefined) throw new Error(`payout request failed: ${summary.hash}`);
  return { ...summary, record: await readPayout(ctx, summary.txId, agent) };
}

export async function cancelPayout(ctx, { ownerWallet, txId, gas }) {
  const guard = new GuardController(ctx.publicClient, ownerWallet, ctx.account, chainOf(ctx));
  const limit = await gasFor(ctx, { wallet: ownerWallet, functionName: 'cancelTimeLockExecution', args: [BigInt(txId)], floor: GAS.cancel, gas });
  const sent = await guard.cancelTimeLockExecution(BigInt(txId), { from: ownerWallet.account.address, gas: limit });
  return requireInner(summarize(ctx, await wait(ctx, sent.hash)), 'CANCELLED', 'cancel payout');
}

export async function approvePayoutAfterDelay(ctx, { ownerWallet, txId, gas }) {
  const record = await readPayout(ctx, txId, ownerWallet.account.address);
  const to = record.to, amount = BigInt(record.amount);
  const before = { account: await balanceOf(ctx, ctx.account), recipient: await balanceOf(ctx, to) };
  const guard = new GuardController(ctx.publicClient, ownerWallet, ctx.account, chainOf(ctx));
  const limit = await gasFor(ctx, { wallet: ownerWallet, functionName: 'approveTimeLockExecution', args: [BigInt(txId)], floor: GAS.payout + DEFAULT_INNER_GAS_LIMIT, gas });
  const sent = await guard.approveTimeLockExecution(BigInt(txId), { from: ownerWallet.account.address, gas: limit });
  return settlePayout(ctx, summarize(ctx, await wait(ctx, sent.hash)), { to, amount, before, label: 'delayed approval' });
}

export async function approvePayoutWithOwnerMetaTx(ctx, { ownerWallet, broadcasterWallet, txId, gas, ttlSeconds }) {
  const record = await readPayout(ctx, txId, ownerWallet.account.address);
  const to = record.to, amount = BigInt(record.amount);
  const before = { account: await balanceOf(ctx, ctx.account), recipient: await balanceOf(ctx, to) };
  const metaTx = await signOwnerMetaTx(ctx, { ownerWallet, ttlSeconds, txId, action: A.SIGN_META_APPROVE, handlerSelector: GUARD.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR });
  const summary = await relayMetaTx(ctx, { broadcasterWallet, metaTx, method: 'approveTimeLockExecutionWithMetaTx', gas, gasFloor: GAS.payout + DEFAULT_INNER_GAS_LIMIT });
  return settlePayout(ctx, summary, { to, amount, before, label: 'owner meta-tx approval' });
}

export async function attemptAccountCall(ctx, { wallet, functionName, args, send = true, gas = GAS.attempt }) {
  const request = { address: ctx.account, abi: basicAccountAbi, functionName, args, account: wallet.account };
  let refusal;
  try { await ctx.publicClient.simulateContract(request); } catch (error) { refusal = explainError(error, { abi: ALL_ERROR_ABI }); }
  if (!refusal) return { reverted: false, caller: wallet.account.address, functionName };
  const out = { reverted: true, caller: wallet.account.address, functionName, errorName: refusal.errorName, selector: refusal.selector ?? refusal.raw?.slice(0, 10),
    args: Object.fromEntries(Object.entries(refusal.args ?? {}).map(([key, value]) => [key, typeof value === 'bigint' ? value.toString() : value])), raw: refusal.raw };
  if (!send || refusal.kind !== 'revert') return out;
  const hash = await wallet.writeContract({ ...request, chain: chainOf(ctx), gas });
  const receipt = await wait(ctx, hash);
  return { ...out, hash, status: receipt.status, gasUsed: receipt.gasUsed.toString() };
}

export const attemptPayoutRequest = (ctx, { wallet, to, amount, token = ctx.token, innerGasLimit = DEFAULT_INNER_GAS_LIMIT, send, gas }) =>
  attemptAccountCall(ctx, { wallet, send, gas, functionName: 'executeWithTimeLock', args: [token, 0n, TRANSFER_SELECTOR, transferParams(to, amount), innerGasLimit, ERC20_TRANSFER_OPERATION] });

export const attemptPayoutApproval = (ctx, { wallet, txId, send, gas }) =>
  attemptAccountCall(ctx, { wallet, send, gas, functionName: 'approveTimeLockExecution', args: [BigInt(txId)] });

export async function readTreasuryPolicy(publicClient, account, token, { readAs, chain } = {}) {
  const ctx = { publicClient, account, token, chain };
  const open = new GuardController(publicClient, undefined, account, chainOf(ctx));
  const [owner, broadcasters, recovery, timeLockPeriodSec] = await Promise.all([open.owner(), open.getBroadcasters(), open.getRecovery(), open.getTimeLockPeriodSec()]);
  const sender = readAs ?? owner;
  const reader = new GuardController(publicClient, undefined, account, chainOf(ctx), sender);
  const roles = [];
  for (const roleHash of await reader.getSupportedRoles()) {
    const [rawInfo, wallets, permissions] = await Promise.all([reader.getRole(roleHash), reader.getAuthorizedWallets(roleHash), reader.getActiveRolePermissions(roleHash)]);
    const info = roleInfo(rawInfo);
    roles.push({ roleHash, name: info.roleName, isProtected: info.isProtected, maxWallets: info.maxWallets.toString(), wallets,
      transferActions: actionsOf(permissions.find(row => same(row.functionSelector, TRANSFER_SELECTOR))?.grantedActionsBitmap ?? 0).map(txActionName),
      grants: permissions.map(row => ({ selector: row.functionSelector, actions: actionsOf(row.grantedActionsBitmap).map(txActionName) })) });
  }
  const pendingIds = await reader.getPendingTransactions();
  const pending = [];
  for (const txId of pendingIds) pending.push(describeRecord(await reader.getTransaction(txId)));
  const custom = roles.filter(role => !role.isProtected);
  const whitelistedTransferTargets = await reader.getFunctionWhitelistTargets(TRANSFER_SELECTOR);
  return { account, token, readAs: sender, owner, broadcasters, recovery, timeLockPeriodSec: timeLockPeriodSec.toString(),
    transferSelector: TRANSFER_SELECTOR, whitelistedTransferTargets,
    tokenWhitelisted: whitelistedTransferTargets.some(target => same(target, token)),
    agentRoles: custom.map(role => ({ name: role.name, roleHash: role.roleHash, wallets: role.wallets, transferActions: role.transferActions })),
    roles, pendingCount: pending.length, pending, tokenBalance: (await balanceOf(ctx, account)).toString() };
}

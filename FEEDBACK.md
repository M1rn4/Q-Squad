# Bloxchain Builder Feedback

Q-Squad is a squad of specialist agents that other agents hire for a signed post-quantum analysis and mitigation plan, paid through x402. Bloxchain holds the money: the address buyers pay is an official `BasicAccount`, and the agent's own key can only ask for a payout.

## Setup

- Packages: `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0, viem 2.58.10, Node 24, ESM only.
- Contracts: the official catalog `createx-v1.1.0` only. `BasicFactory` `0xd0b7fb73518a6f02a06213c909ecb9f410c48da8`, `BasicAccount` implementation `0xcD82b509a099B69e612eBC8c20bBe9f900b17402`. Nothing redeployed.
- Networks: Base Sepolia (the treasury that x402 buyers pay) and Ethereum Sepolia (a second governed account, listed by the ENS name `q-squad.eth`).
- Code: `particlecs/treasury.mjs` (rules, payouts, refusals, reading the policy), `scripts/setup-treasury.mjs` (create the account and send only the rules that are missing), `scripts/setup-sepolia.mjs` (the Ethereum Sepolia account), `app/service/hosted.mjs` (shows the live policy), `app/specialists/wallet.mjs` (uses `isClone` to tell a governed account from a plain wallet).

## What we built with it

| Rule | How it is enforced |
| --- | --- |
| Only test USDC can leave the treasury | `ADD_TARGET_TO_WHITELIST` for `transfer(address,uint256)`, with the USDC contract as the only target |
| The agent key may ask, never move | Custom role `PAYOUT_AGENT` with `EXECUTE_TIME_DELAY_REQUEST` on `transfer` and on `executeWithTimeLock`, and nothing else |
| A human releases or cancels | The owner holds approve, cancel and the meta-transaction signing actions. The broadcaster holds only the meta-transaction execution actions |
| There is time to review | Time lock of one day, the minimum the account accepts |

On-chain, Base Sepolia. The [treasury](https://sepolia.basescan.org/address/0x93cFCBfd6bb895D0Bc2E98ddF5327B77C96C8a47) is the address that x402 buyers pay, and `q-squad.eth` publishes it as the payee.

- Created and configured: [mint](https://sepolia.basescan.org/tx/0x73ea4a597e365904ff21c9cacd4ad561eeffe0e402dc738188189b20c5829765) · [whitelist USDC](https://sepolia.basescan.org/tx/0xfa2f00a5c364b1c625b2e52f25e546064e3d731c5b59290d9e4d35646ecda171) · [role and agent key](https://sepolia.basescan.org/tx/0xabe20559dc918f9516592e985833be7b9d4f5f144665d55cc86d63e1412fe16f) · [grants](https://sepolia.basescan.org/tx/0xa48ceda61afc76298185e7e6d6f2d0614db85453efce938a68fc186009485af8). The three rule batches are signed by the owner and sent by the broadcaster.
- Income: buyer agents pay 0.001 test USDC per analysis through x402: [website analysis](https://sepolia.basescan.org/tx/0x6aafc58952212641d123f9d0cb50ddb3394084d74b052e1bfd0be418ac574020) · [repository analysis](https://sepolia.basescan.org/tx/0x5b61a430e8e3b8a394f635ce72c90696896215ac735fb2b5c2c2a5d8075ad1b4)
- The live policy is public at [`/api/agent`](https://q-squad.vercel.app/api/agent) under `treasury.policy`.

On-chain, Ethereum Sepolia: [governed account](https://sepolia.etherscan.io/address/0x4B0268C71Fc0e900F583EB6cdAE17b91aa78C3C3) · [mint](https://sepolia.etherscan.io/tx/0x7198dd017831f1d0f7c1661ced12c838e35fa8c7d8de6789e5dee02ae5fb5f98) · [the ENS name publishes the Base Sepolia treasury as payee](https://sepolia.etherscan.io/tx/0x99d1f276b1bac1a57761e6ac04eff4d0b2389aeca6fe4a53e31834bf67a09c2a)

Allowed and rejected, on the same treasury:

- Allowed · Payout request pending: [the agent asks for 0.000001 test USDC](https://sepolia.basescan.org/tx/0x941cfa64ee93d712a69a82d11002aa49649450c0cb4dba35a42b2cb71e87731c). The request is `PENDING` (Bloxchain id 4) and no USDC moved.
- Rejected · Agent cannot approve: [the same key tries to approve its own request](https://sepolia.basescan.org/tx/0xf9979abd99b1b7a2090b9aa81f0313f0c9ff5fe5ddc6622033a069be1bf1852d). The simulation answers `NoPermission(agent)` and the mined receipt is `reverted`.

Not exercised on this deployment yet: an owner release or an owner cancel of that request.

## What worked well

- `BasicFactory.cloneBlox`, `cloneAddressFromReceipt` and `isClone`. Our wallet specialist treats "is a clone of the official factory" as the definition of a governed account.
- One catalog address on every network. The same factory address works on Ethereum Sepolia and Base Sepolia with no changes.
- `getOfficialBasicMint`, `resolveOfficialNetwork` and `basicFactorySendGasLimit`: the script takes addresses and gas limits from the catalog and holds no numbers of its own.
- `MetaTransactionSigner` and the handler selectors make "owner signs, broadcaster pays gas" simple once the model is clear.
- `explainError` with `ALL_ERROR_ABI` turns a refusal into a named error with arguments.
- `readInnerOutcomes` and `txIdFromReceipt` for reading the inner record out of a receipt.
- Every rule can be read back, so the setup script sends only what is missing. That saved us when an RPC endpoint failed halfway: we ran the script again and it continued.
- The integrator checklist in the docs is the most useful page. It explains `readAs` and "a mined transaction is not a successful one" before they hurt.

## Friction

1. **`getRole()` typing.** Typed as an object, it returns a positional array of five values at runtime with viem, so `info.maxWallets` is `undefined`. We normalise it by hand.
2. **Two wrappers for one address.** `roleConfigBatchRequestAndApprove` lives on `RuntimeRBAC`, the guard batches on `GuardController`. One `BasicAccount` wrapper would remove a class of mistakes.
3. **`docs/runtime-rbac.md` is behind SDK 2.0.2.** It imports from `@bloxchain/sdk/typescript`, which the package does not export. It encodes `CREATE_ROLE` as `(string, uint256, tuple[])` where the SDK encodes `(string, uint256)`. It uses string action types and signs with `signMessage`.
4. **Pre-registered schemas.** The guide says to register the function schema before granting it to a role. On a new `BasicAccount`, `transfer(address,uint256)` is already registered: our grants on `0xa9059cbb` completed with no registration. Registering it again fails inside with `ResourceAlreadyExists` and the batch is lost. We read the schema first and register only when it is missing.
5. **Inner failures.** `assertInnerSuccess` and the checklist cover the main case well. One gap is left: it throws on `FAILED` but passes when nothing reached `COMPLETED`. We keep our own check that requires `COMPLETED` on every write.
6. **One error for two missing grants.** A custom role needs the action on the execution selector (`transfer`) and on the handler (`executeWithTimeLock`). Missing either one gives `NoPermission(caller)` with no hint which. `NoPermissionForFunction` is declared in `SharedValidation.sol` but nothing uses it.
7. **Role-gated views.** Now documented, and `readAs` works: `getRole`, `getAuthorizedWallets` and `getFunctionWhitelistTargets` revert for an anonymous call and answer with the owner as sender. It still means a third party must know the owner address and depend on the node accepting a `from` to audit an account.
8. **CommonJS.** `exports` has only the `import` condition. `require('@bloxchain/sdk')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` on Node 24.
9. **Gas for configuration is high and not documented.** On Base Sepolia: 644,835 to whitelist one target, 1,418,201 to create the role, add the wallet and add one grant, 1,582,162 for three more grants. Total 3,645,198.
10. **Thin margin for the mint on Base Sepolia.** It used 16,152,497 of the 16,777,216 per-transaction cap, 96%. The catalog gives one shared number observed on Arbitrum Sepolia; the `base-sepolia` entry has no gas note of its own.
11. **The mint on Ethereum Sepolia needs an RPC that simulates 100M gas.** It used 76,738,279 gas (the catalog says 76,742,295 and a send limit of 100M). Common public endpoints cap simulation gas below that, and the SDK then fails with a bare `OperationFailed` before anything is sent. We had to try endpoints until one simulated it, and those rate-limit quickly.
12. **Minimum time lock of one day.** With `MIN_TIME_LOCK_PERIOD = 1 days` and no official short variant, "wait, then release" cannot be shown live on a public testnet. Only hold-then-cancel and hold-then-owner-approval fit in a demo.
13. **A second funded key from the first transaction.** Every rule change is a meta-transaction, and one role cannot hold the sign and the execute action on the same selector (`ConflictingMetaTxPermissions`). Reasonable for production; worth saying at the top of the quick start.
14. **Small API details.** Encoders such as `encodeCreateRole(_client, _definitionAddress, …)` take two leading arguments they do not use. There is no exported constant for the `ERC20_TRANSFER` operation type, only `ERC20_TRANSFER_SELECTOR`. It is unclear what `handlerForSelectors` should be on a grant for a flexible schema; we use `resolveHandlerForSelectors`.
15. **Code-hash comparison.** The deployed `BasicAccount` runtime is 21,053 bytes. The `deployedBytecode` in the npm artifact is 21,094 bytes, with link placeholders and a longer metadata trailer. A verifier cannot compare hashes directly.
16. **No ERC-1271 on `BasicAccount`.** The account cannot sign, so it cannot give signed consent to be listed under an ENS name. We link the treasury from ENS with an address record and a payment preference instead.

## Feature requests

- A strict mode for `assertInnerSuccess` that throws unless a record reached `COMPLETED`.
- One `BasicAccount` SDK class, and a `describePolicy(account)` read that returns roles, grants, whitelist, time lock and pending records in one call, readable by anyone.
- A short-time-lock test variant in the official catalog, clearly marked as test-only.
- ERC-1271, or a documented consent path, so a governed account can be bound to an ENS identity.
- For the Ethereum Sepolia mint: an error that says the RPC capped the simulation, and a note in the catalog with endpoints known to work.
- An MCP server or tool descriptions for "request payout" and "read policy", so an agent framework can use an account without custom code.

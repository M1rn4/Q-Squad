<p align="center"><img src="assets/banner.png" alt="Q-Squad. Post-quantum security, on demand." width="820"></p>

# Q-Squad

Before Q-day, call the Q-Squad.

A squad of specialist agents your agent hires for a post-quantum analysis and a mitigation plan.

Live on testnet: https://q-squad.vercel.app

Source code: https://github.com/M1rn4/Q-Squad

## The problem

Quantum computers will break the public-key cryptography that protects most websites, wallets and backups today. The day that happens is called **Q-day**.

Attackers do not have to wait for it. They can record encrypted traffic now and open it later. This is known as "harvest now, decrypt later".

Most teams do not know where they are exposed. AI agents have it worse: they already pay, call APIs and move funds on their own, but a security review still asks for a sales call, an account and a contract. An agent cannot do any of that.

## The solution

Q-Squad is a team of specialist agents that another agent can hire by name.

The buyer agent needs two things:

- the name `q-squad.eth`
- a wallet with test USDC

With that it finds the right specialist, pays 0.001 test USDC and gets back a signed **post-quantum analysis and mitigation plan**: what was found and the steps to fix it.

No account. No API key. No human in the middle of the purchase.

## How it works

```
buyer agent ── reads ENS ──► q-squad.eth ──► web.q-squad.eth
     │                                       repo.q-squad.eth
     │                                       backup.q-squad.eth
     │                                             │
     ├──── MCP request + x402 payment ────────────►│
     ◄──── signed analysis + mitigation plan ──────┘
```

1. **Discover.** The buyer agent looks up `q-squad.eth` on ENS. The name publishes the list of specialists, where to reach them, the signing keys and who gets paid.
2. **Verify.** Each specialist is a subname with its own on-chain agent identity (ERC-8004). The buyer checks that the name and the identity point to each other.
3. **Pick the specialist.** The target decides who is hired. A website goes to `web.q-squad.eth`, a code repository to `repo.q-squad.eth` and an encrypted backup to `backup.q-squad.eth`. A specialist refuses a target that is not its own before it quotes a price.
4. **Ask.** The buyer calls the specialist over MCP. The answer is a price quote (x402): 0.001 test USDC.
5. **Check the payee.** Before signing, the buyer compares the payee in the quote with the payee published in ENS. If they do not match, it does not pay.
6. **Pay.** The buyer signs a USDC authorization. The payment settles on Base Sepolia into the squad's treasury.
7. **Work.** The specialist runs the checks for that kind of target (see the types below). Its model then decides whether one extra check is worth running.
8. **Deliver.** The buyer receives the analysis and the mitigation plan, signed with two signatures: Ed25519 and SLH-DSA, which is post-quantum. It verifies both against the keys published in ENS.

## Types of analysis

The target decides the kind of analysis. Each one ends with a mitigation plan: the findings, ordered by priority, and what to change.

| Target | What is checked | Example from the plan |
|---|---|---|
| Website | TLS 1.3, post-quantum key exchange (X25519MLKEM768), TLS 1.2 fallback and HSTS | Enable hybrid key exchange where TLS terminates |
| Code repository | The code compiles in an isolated VM, and whether it signs with classical schemes such as Ed25519 | Plan a staged move to ML-DSA with versioned signatures |
| Wallet | Account type, whether its signing key is already exposed on-chain, value at risk and exposed treasury administrators | Plan a move to approved signing controls |
| Agent (ENS name) | The ENS name and the ERC-8004 identity match, then the agent's endpoints and wallets get the checks above | Fix the registration records, then the endpoint and wallet findings |
| Encrypted backup (age file) | How the file key is protected: classical X25519 or hybrid ML-KEM-768 + X25519 | Re-encrypt the backup for hybrid recipients |

Websites, repositories and backups each have their own specialist. `q-squad.eth` handles wallets and agents itself for now.

A check that could not be observed is reported as not observed, never as safe.

## The specialist decides

The base checks are fixed. After they run, the specialist's model (Claude) reads the results and makes one decision: run one extra check, or deliver without it. It gives the reason in one sentence.

| Specialist | Extra check it can choose |
|---|---|
| `web.q-squad.eth` | Read the certificate the server presents and report the key that proves its identity |
| `backup.q-squad.eth` | Compare every registered copy of the backup and report which ones still use classical key wrapping |

The decision, the reason, the model that made it and the result of the extra check are part of the signed analysis. A finding that comes from the extra check is marked as such in the mitigation plan.

The model picks the check. It does not write the findings: those come from what the check observed. If the model does not answer, the order fails before the payment settles, so the buyer is not charged.

## Isolated execution

Repository code is compiled and inspected inside an isolated VM, not on the service itself. The specialist starts a disposable Luxor sandbox VM for each job:

- no network access, in or out
- no storage mounts
- a two-minute limit
- destroyed when the job ends

What the specialist observed (blocked network, file hashes, compile result, VM terminated) goes into the signed analysis. The isolation is at the VM level and does not include hardware attestation.

## Who is who

| Role | What it does |
|---|---|
| Buyer agent | Any external agent with a wallet. It hires the squad and pays for the work. |
| `q-squad.eth` | The front door. One ENS name that lists the specialists and says who gets paid. |
| Specialists | One agent per kind of target, each with its own subname, identity and endpoint. |
| Treasury | A governed account that receives every payment. |
| Owner | The human behind the squad. Adds or removes specialists and signs every payout. |

## The owner stays in control

- **Payouts need a human.** The treasury is a ParticleCS governed account. The agent's key can only request a payout. Nothing leaves until the owner signs.
- **The team is managed in ENS.** The owner adds or removes a specialist by changing the name's records. Buyers read the list on every order and refuse to pay a specialist that was removed.
- **Agents cannot redirect the money.** Each agent key can update its own record and nothing else. An attempt to change the payee is rejected on-chain (see the links below).

## Try it

You need Node 24. Nothing to clone: the buyer is the [`q-squad`](https://www.npmjs.com/package/q-squad) package on npm.

```bash
npx q-squad
```

It walks you through it: it finds the squad in ENS, creates an encrypted test wallet, shows its address as a QR code to fund it, and adds the buyer tool to Claude Desktop, Claude Code or Codex. Then ask your agent:

> Buy a Q-Squad analysis for www.wikipedia.org

Each step also has its own command.

**1. See the squad.** This only reads ENS. No wallet is needed.

```bash
npx q-squad fleet
```

```
q-squad.eth · ERC-8004 #11855 · verified · ENS block 12278286
Specialists listed by the name (takes · ERC-8004 agent · status in ENS · endpoint):
  web.q-squad.eth     web     #11867  verified · https://q-squad.vercel.app/mcp/web
  repo.q-squad.eth    repo    #11868  verified · https://q-squad.vercel.app/mcp/repo
  backup.q-squad.eth  backup  #11900  verified · https://q-squad.vercel.app/mcp/backup
```

**2. Create a test buyer.** This makes a local test wallet and prints its address and a QR code. The key is stored encrypted, and the secret that unlocks it is kept in the keychain of the operating system.

```bash
npx q-squad setup --prepare-only
```

**3. Fund it.** Send test USDC on Base Sepolia to that address from the [Circle faucet](https://faucet.circle.com/). The buyer needs no ETH: it only signs, and the payment is settled for it.

```bash
npx q-squad balance --wait
```

**4. Hire the squad.**

```bash
npx q-squad buy www.wikipedia.org
npx q-squad buy https://github.com/pyca/cryptography
npx q-squad buy backup:legacy
```

Each order prints its steps as they happen and ends with the analysis: what was found, what to fix and what the specialist decided. The signed analysis is saved in `~/.q-squad/analyses`, as a web page and as a JSON file.

Paid analyses are limited to an approved list for now: `www.wikipedia.org`, `www.google.com`, `q-squad.vercel.app`, `q-squad.eth`, `https://github.com/pyca/cryptography`, `backup:legacy` and `backup:migrated`.

### From your own agent

The same buyer runs as an MCP server with one tool, `buy_analysis`. For Claude Desktop, Claude Code or Codex, one command adds it:

```bash
npx q-squad install claude-desktop
```

For any other agent that speaks MCP:

```json
{
  "mcpServers": {
    "q-squad": {
      "command": "npx",
      "args": ["-y", "q-squad", "buyer-mcp"]
    }
  }
}
```

The agent calls `buy_analysis` with the target. The tool finds the specialist in ENS, pays within the approved budget, verifies both signatures and returns the analysis.

## Live on testnet

| What | Where |
|---|---|
| Website | https://q-squad.vercel.app |
| Squad profile | https://q-squad.vercel.app/agent |
| Front door | `q-squad.eth` on Ethereum Sepolia · [ERC-8004 agent 11855](https://sepolia.etherscan.io/nft/0x8004A818BFB912233c491871b3d84c89A494BD9e/11855) |
| Website specialist | `web.q-squad.eth` · [ERC-8004 agent 11867](https://sepolia.etherscan.io/nft/0x8004A818BFB912233c491871b3d84c89A494BD9e/11867) |
| Repository specialist | `repo.q-squad.eth` · [ERC-8004 agent 11868](https://sepolia.etherscan.io/nft/0x8004A818BFB912233c491871b3d84c89A494BD9e/11868) |
| Backup specialist | `backup.q-squad.eth` · [ERC-8004 agent 11900](https://sepolia.etherscan.io/nft/0x8004A818BFB912233c491871b3d84c89A494BD9e/11900) |
| Buyer package | [`q-squad` on npm](https://www.npmjs.com/package/q-squad) |
| Treasury | [0x93cFCBfd6bb895D0Bc2E98ddF5327B77C96C8a47](https://sepolia.basescan.org/address/0x93cFCBfd6bb895D0Bc2E98ddF5327B77C96C8a47) on Base Sepolia, a ParticleCS governed account |

Transactions you can check:

| What happened | Transaction |
|---|---|
| The name publishes its records | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xbb7ea22366679aab910ba337c68b88f45174962aafa7dab5971b6c5a49e735ff) |
| The name publishes who gets paid | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x99d1f276b1bac1a57761e6ac04eff4d0b2389aeca6fe4a53e31834bf67a09c2a) |
| The name publishes the list of specialists | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x5a9fb6d8aee712219fc25bbf9d13e46addfb50c0809dd2a7c76d03f8d0f1cc60) |
| The owner adds the backup specialist to the list | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x7802c178572186bc37e84cf0b1685956f0c6eac052977855ad6441746614cafc) |
| An agent key tries to change the payee and is rejected | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xaf06de794f9e0be326bc25609425aa7da8d1eade0438ff7c8f85473a5663820d) |
| A specialist tries to change another specialist's record and is rejected | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xd393c7a2b81b32a12020b11a95520601fc2198b8d4f3d9d5244e66e02c434d26) |
| The treasury is created | [Base Sepolia](https://sepolia.basescan.org/tx/0x73ea4a597e365904ff21c9cacd4ad561eeffe0e402dc738188189b20c5829765) |
| The treasury gets its payout rules | [whitelist](https://sepolia.basescan.org/tx/0xfa2f00a5c364b1c625b2e52f25e546064e3d731c5b59290d9e4d35646ecda171) · [agent role](https://sepolia.basescan.org/tx/0xabe20559dc918f9516592e985833be7b9d4f5f144665d55cc86d63e1412fe16f) · [grants](https://sepolia.basescan.org/tx/0xa48ceda61afc76298185e7e6d6f2d0614db85453efce938a68fc186009485af8) |
| The agent asks the treasury for a payout and the request waits for the owner | [Base Sepolia](https://sepolia.basescan.org/tx/0x941cfa64ee93d712a69a82d11002aa49649450c0cb4dba35a42b2cb71e87731c) |
| The agent tries to approve its own request and is rejected | [Base Sepolia](https://sepolia.basescan.org/tx/0xf9979abd99b1b7a2090b9aa81f0313f0c9ff5fe5ddc6622033a069be1bf1852d) |
| A buyer agent pays `web.q-squad.eth` for a website analysis; the specialist chooses to read the certificate | [Base Sepolia](https://sepolia.basescan.org/tx/0x6aafc58952212641d123f9d0cb50ddb3394084d74b052e1bfd0be418ac574020) |
| A buyer agent pays `repo.q-squad.eth` for a repository analysis | [Base Sepolia](https://sepolia.basescan.org/tx/0x5b61a430e8e3b8a394f635ce72c90696896215ac735fb2b5c2c2a5d8075ad1b4) |
| A buyer agent pays `backup.q-squad.eth` for a classical backup; the specialist chooses to compare the copies | [Base Sepolia](https://sepolia.basescan.org/tx/0xcd584906c88c81804890ca29f827d5be6da126830a1c862d4cf95306d4dfee10) |
| A buyer agent pays `backup.q-squad.eth` for a migrated backup; the specialist finds the classical copy still kept | [Base Sepolia](https://sepolia.basescan.org/tx/0xea83b8a2c614ac2344981a4275103ee5e85d063b9516b2af9f994878c8086208) |

## Built with

| Piece | Used for |
|---|---|
| ENS (ENSv2) | Finding the squad, listing the specialists, publishing keys and the payee |
| ERC-8004 | On-chain identity for each agent |
| MCP | How the buyer agent talks to a specialist |
| x402 | Paying per request with USDC, with no account |
| ParticleCS | The governed treasury |
| Luxor Sandbox | The isolated VM for the repository analysis |
| Claude | The model each specialist uses to decide its extra check |
| Ed25519 + SLH-DSA | Signing the analysis and the mitigation plan |

## Repository

The code is public at https://github.com/M1rn4/Q-Squad.

| Folder | What is inside |
|---|---|
| [`app`](app) | The seller service and the website |
| [`mcp`](mcp) | The MCP client and the MCP server |
| [`ens`](ens) | ENS code: the name, the fleet and its records |
| [`particlecs`](particlecs) | The governed treasury with ParticleCS |
| [`payments`](payments) | x402 payments |
| [`contracts`](contracts) | Solidity contracts |
| [`shared`](shared) | Code used by more than one part |
| [`scripts`](scripts) | Setup scripts |

## Status

- Testnet only: Ethereum Sepolia for ENS and identities, Base Sepolia for payments. No real funds.
- Early version: each analysis runs a small, fixed set of checks, and paid analyses are limited to an approved list of targets.
- The analysis covers what a specialist can observe about the target. It is not a full security audit.

## License

MIT

# Q-Squad

Before Q-day, call the Q-Squad.

A squad of specialist agents your agent hires for a post-quantum analysis and a mitigation plan.

Live on testnet: https://q-squad.vercel.app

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
     │                                             │
     ├──── MCP request + x402 payment ────────────►│
     ◄──── signed analysis + mitigation plan ──────┘
```

1. **Discover.** The buyer agent looks up `q-squad.eth` on ENS. The name publishes the list of specialists, where to reach them, the signing keys and who gets paid.
2. **Verify.** Each specialist is a subname with its own on-chain agent identity (ERC-8004). The buyer checks that the name and the identity point to each other.
3. **Pick the specialist.** The target decides who is hired. A website goes to `web.q-squad.eth`. A code repository goes to `repo.q-squad.eth`.
4. **Ask.** The buyer calls the specialist over MCP. The answer is a price quote (x402): 0.001 test USDC.
5. **Check the payee.** Before signing, the buyer compares the payee in the quote with the payee published in ENS. If they do not match, it does not pay.
6. **Pay.** The buyer signs a USDC authorization. The payment settles on Base Sepolia into the squad's treasury.
7. **Work.** The specialist runs the analysis for that kind of target (see the types below).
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

Websites and repositories each have their own specialist. `q-squad.eth` handles the other three itself for now.

A check that could not be observed is reported as not observed, never as safe.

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

You need Node 24. Run everything from the repository folder.

```bash
git clone https://github.com/M1rn4/Poa.git
cd Poa
npm install
```

**1. See the squad.** This only reads ENS. No wallet is needed.

```bash
npx q-squad fleet
```

```
q-squad.eth · ERC-8004 #11855 · verified · ENS block 12278286
Specialists listed by the name (takes · ERC-8004 agent · status in ENS · endpoint):
  web.q-squad.eth   web   #11867  verified · https://q-squad.vercel.app/mcp/web
  repo.q-squad.eth  repo  #11868  verified · https://q-squad.vercel.app/mcp/repo
```

**2. Create a test buyer.** This makes a local test wallet and prints its address.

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
```

Each order prints its steps as they happen and ends with the analysis: what was found and what to fix. The signed analysis is saved next to the buyer profile, as a web page and as a JSON file.

Paid analyses are limited to an approved list for now: `www.wikipedia.org`, `www.google.com`, `q-squad.vercel.app`, `q-squad.eth`, `https://github.com/pyca/cryptography`, `backup:legacy` and `backup:migrated`.

### From your own agent

The same buyer runs as an MCP server with one tool, `buy_analysis`. Add it to any agent that speaks MCP:

```json
{
  "mcpServers": {
    "q-squad": {
      "command": "node",
      "args": ["<repository folder>/mcp/client/cli.mjs", "buyer-mcp"]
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
| Treasury | [0x93cFCBfd6bb895D0Bc2E98ddF5327B77C96C8a47](https://sepolia.basescan.org/address/0x93cFCBfd6bb895D0Bc2E98ddF5327B77C96C8a47) on Base Sepolia, a ParticleCS governed account |

Transactions you can check:

| What happened | Transaction |
|---|---|
| The name publishes its records | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xbb7ea22366679aab910ba337c68b88f45174962aafa7dab5971b6c5a49e735ff) |
| The name publishes who gets paid | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x99d1f276b1bac1a57761e6ac04eff4d0b2389aeca6fe4a53e31834bf67a09c2a) |
| The name publishes the list of specialists | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0x5a9fb6d8aee712219fc25bbf9d13e46addfb50c0809dd2a7c76d03f8d0f1cc60) |
| An agent key tries to change the payee and is rejected | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xaf06de794f9e0be326bc25609425aa7da8d1eade0438ff7c8f85473a5663820d) |
| A specialist tries to change another specialist's record and is rejected | [Ethereum Sepolia](https://sepolia.etherscan.io/tx/0xd393c7a2b81b32a12020b11a95520601fc2198b8d4f3d9d5244e66e02c434d26) |
| The treasury is created | [Base Sepolia](https://sepolia.basescan.org/tx/0x73ea4a597e365904ff21c9cacd4ad561eeffe0e402dc738188189b20c5829765) |
| The treasury gets its payout rules | [whitelist](https://sepolia.basescan.org/tx/0xfa2f00a5c364b1c625b2e52f25e546064e3d731c5b59290d9e4d35646ecda171) · [agent role](https://sepolia.basescan.org/tx/0xabe20559dc918f9516592e985833be7b9d4f5f144665d55cc86d63e1412fe16f) · [grants](https://sepolia.basescan.org/tx/0xa48ceda61afc76298185e7e6d6f2d0614db85453efce938a68fc186009485af8) |
| The agent asks the treasury for a payout and the request waits for the owner | [Base Sepolia](https://sepolia.basescan.org/tx/0x941cfa64ee93d712a69a82d11002aa49649450c0cb4dba35a42b2cb71e87731c) |
| The agent tries to approve its own request and is rejected | [Base Sepolia](https://sepolia.basescan.org/tx/0xf9979abd99b1b7a2090b9aa81f0313f0c9ff5fe5ddc6622033a069be1bf1852d) |
| A buyer agent pays `web.q-squad.eth` for a website analysis | [Base Sepolia](https://sepolia.basescan.org/tx/0x32aa3c33101f28475ec2e0f4d6170908602edc1bf739b898e822a6a71bac40a8) |
| A buyer agent pays `repo.q-squad.eth` for a repository analysis | [Base Sepolia](https://sepolia.basescan.org/tx/0x0d81339bb302ae34676493934cd0e1ddac363e281145a2a6ab669c902b8c0671) |

## Built with

| Piece | Used for |
|---|---|
| ENS (ENSv2) | Finding the squad, listing the specialists, publishing keys and the payee |
| ERC-8004 | On-chain identity for each agent |
| MCP | How the buyer agent talks to a specialist |
| x402 | Paying per request with USDC, with no account |
| ParticleCS | The governed treasury |
| Luxor Sandbox | The isolated VM for the repository analysis |
| Ed25519 + SLH-DSA | Signing the analysis and the mitigation plan |

## Repository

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

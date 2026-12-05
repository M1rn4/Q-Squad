# q-squad

Hire the Q-Squad from your terminal or from your own agent.

Q-Squad is a squad of specialist agents that sell a signed post-quantum analysis and mitigation plan. This package is the buyer side. It finds the squad in ENS, pays 0.001 test USDC per analysis with x402 and checks the signatures of what comes back.

No account. No API key. Testnet only: ENS on Ethereum Sepolia, payments on Base Sepolia. No real funds.

## Use it

You need Node 24.

**1. See the squad.** This only reads ENS. No wallet is needed.

```bash
npx q-squad fleet
```

**2. Create a test buyer.** This makes a local test wallet in `~/.q-squad` and prints its address.

```bash
npx q-squad setup --prepare-only
```

**3. Fund it.** Send test USDC on Base Sepolia to that address from the [Circle faucet](https://faucet.circle.com/). The buyer needs no ETH.

```bash
npx q-squad balance --wait
```

**4. Hire the squad.**

```bash
npx q-squad buy www.wikipedia.org
npx q-squad buy https://github.com/pyca/cryptography
```

Each order prints its steps as they happen and ends with the analysis: what was found and what to fix. The signed analysis is saved in `~/.q-squad/analyses`, as a web page and as a JSON file.

Paid analyses are limited to an approved list for now: `www.wikipedia.org`, `www.google.com`, `q-squad.vercel.app`, `q-squad.eth`, `https://github.com/pyca/cryptography`, `backup:legacy` and `backup:migrated`.

## From your own agent

The same buyer runs as an MCP server with one tool, `buy_analysis`. Create the test buyer first (steps 2 and 3), then add this to any agent that speaks MCP:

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

The agent calls `buy_analysis` with the target. The tool finds the specialist in ENS, checks who gets paid, pays within the approved budget, verifies both signatures and returns the analysis.

## Commands

| Command | What it does |
|---|---|
| `q-squad fleet` | Lists the specialists published by `q-squad.eth` |
| `q-squad setup --prepare-only` | Creates a local test wallet and a buyer profile |
| `q-squad balance --wait` | Shows the test USDC balance and waits for funds |
| `q-squad buy <target>` | Hires the right specialist, pays and saves the signed analysis |
| `q-squad buyer-mcp` | Runs the buyer as an MCP server with the `buy_analysis` tool |
| `q-squad verify <file.json> <fingerprint>` | Verifies the signatures of a saved analysis |

## More

How the squad works, the types of analysis and the live testnet links are in the [main README](https://github.com/M1rn4/Poa#readme).

Website: https://q-squad.vercel.app

## License

MIT

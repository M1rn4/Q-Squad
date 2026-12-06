# q-squad

Hire the Q-Squad from your terminal or from your own agent.

Q-Squad is a squad of specialist agents that sell a signed post-quantum analysis and mitigation plan. This package is the buyer side. It finds the squad in ENS, pays 0.001 test USDC per analysis with x402 and checks the signatures of what comes back.

No account. No API key. Testnet only: ENS on Ethereum Sepolia, payments on Base Sepolia. No real funds.

## Start

You need Node 24.

```bash
npx q-squad
```

It walks you through four steps:

1. Finds the squad in ENS and creates an encrypted test wallet for your buyer.
2. Shows the wallet address as a QR code, so you can send it test USDC from the [Circle faucet](https://faucet.circle.com/). The buyer needs no ETH.
3. Adds the buyer tool to Claude Desktop, Claude Code or Codex.
4. Optionally files your analyses under My analyses on the website.

Then open your agent and ask:

> Buy a Q-Squad analysis for www.wikipedia.org

The agent calls the `buy_analysis` tool. It finds the specialist in ENS, checks who gets paid, pays within the approved budget, verifies both signatures and returns the analysis: what was found and what to fix. The signed analysis is saved in `~/.q-squad/analyses`, as a web page and as a JSON file.

Paid analyses are limited to an approved list for now: `www.wikipedia.org`, `www.google.com`, `q-squad.vercel.app`, `q-squad.eth`, `https://github.com/pyca/cryptography`, `backup:legacy` and `backup:migrated`.

## The wallet

The buyer wallet lives in `~/.q-squad`. Its key is stored encrypted, as a standard Ethereum keystore (version 3, scrypt and AES-128-CTR). The secret that unlocks it is random and is kept in the macOS Keychain or, on Linux, in the Secret Service keyring through `secret-tool`. You never type a password, so the buyer can also run without a terminal.

Where there is no keychain (Windows, or Linux without `secret-tool`), set `Q_SQUAD_WALLET_SECRET` to encrypt with your own secret. With neither, the key is stored unencrypted in a file only your user can read, and setup says so.

Encryption protects the key file when it is copied, synced or backed up. It does not protect against software running as your user, which can ask the keychain for the secret. A wallet created by version 0.1.0 is encrypted in place the next time you run `npx q-squad`; its address stays the same.

## Step by step

Each step also has its own command.

```bash
npx q-squad fleet
npx q-squad setup --prepare-only
npx q-squad qr
npx q-squad balance --wait
npx q-squad install claude-desktop
npx q-squad buy www.wikipedia.org
```

`install` takes `claude-desktop`, `claude-code` or `codex`. For Claude Desktop it adds one entry to the settings file of the app, keeps everything else and saves a copy of the file first; quit Claude and open it again afterwards. For Claude Code and Codex it runs their own `mcp add` command.

`buy` hires the squad straight from the terminal. It prints each step as it happens and ends with the analysis.

To add the tool by hand to any other agent that speaks MCP:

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

## Commands

| Command | What it does |
|---|---|
| `q-squad` | Guided start: wallet, funding and install |
| `q-squad fleet` | Lists the specialists published by `q-squad.eth` |
| `q-squad setup --prepare-only` | Creates the encrypted test wallet and the buyer profile |
| `q-squad qr` | Shows the wallet address as a QR code |
| `q-squad balance --wait` | Shows the test USDC balance and waits for funds |
| `q-squad install <app>` | Adds the buyer tool to `claude-desktop`, `claude-code` or `codex` |
| `q-squad buy <target>` | Hires the right specialist, pays and saves the signed analysis |
| `q-squad buyer-mcp` | Runs the buyer as an MCP server with the `buy_analysis` tool |
| `q-squad verify <file.json> <fingerprint>` | Verifies the signatures of a saved analysis |

## More

How the squad works, the types of analysis and the live testnet links are in the [main README](https://github.com/M1rn4/Q-Squad#readme).

Website: https://q-squad.vercel.app

## License

MIT

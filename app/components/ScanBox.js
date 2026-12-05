export default function ScanBox() {
  return (
    <>
      <section className="scanbox">
        <form id="scan-form">
          <label htmlFor="resource">HTTPS URL, GitHub repository, ENS name or EVM wallet</label>
          <div className="inputrow">
            <input id="resource" placeholder="q-squad.eth" required maxLength={2048} />
            <button>Analyze</button>
          </div>
        </form>
        <p id="status" role="status" aria-live="polite">Waiting for a resource.</p>
      </section>
      <section id="checkout-panel" className="panel" hidden>
        <h2>Agent-to-agent checkout</h2>
        <p>The buyer discovers the specialist through ENS, checks the MCP quote, and pays 0.001 test USDC on Base Sepolia. The signed analysis and receipt appear in My analyses.</p>
        <code id="checkout-command" className="command"></code>
      </section>
    </>
  );
}

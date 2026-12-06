export default function Purchase() {
  return (
    <section id="purchase-panel" className="panel" hidden>
      <p className="eyebrow">BUY FROM THIS PAGE · TEST USDC ON BASE SEPOLIA</p>
      <h2>Hire a specialist with your wallet</h2>
      <p>Choose what to analyze and check the scope, the specialist and the price before you connect anything. Signing in and paying are two separate signatures: the first opens your session, the second authorizes exactly the quoted amount.</p>
      <div id="purchase-kinds" className="actions" role="radiogroup" aria-label="What to analyze">
        <button type="button" role="radio" className="secondary" data-kind="web">Website</button>
        <button type="button" role="radio" className="secondary" data-kind="repo">Repository</button>
        <button type="button" role="radio" className="secondary" data-kind="backup">Backup</button>
      </div>
      <label htmlFor="purchase-target">Approved target</label>
      <select id="purchase-target"></select>
      <dl id="purchase-details" className="identity-details"></dl>
      <p className="muted">
        <span id="purchase-ens" role="status"></span> <button id="purchase-ens-retry" type="button" className="secondary" hidden>Read ENS again</button>
      </p>
      <ol className="steps">
        <li><span id="purchase-session"></span><button id="purchase-sign-in" type="button">Sign in with wallet</button></li>
        <li><span id="purchase-quote"></span><button id="purchase-pay" type="button" disabled>Pay 0.001 test USDC</button></li>
      </ol>
      <p id="purchase-status" role="status" aria-live="polite"></p>
      <div id="purchase-resume" hidden>
        <p id="purchase-resume-text"></p>
        <button id="purchase-resume-button" type="button">Resume purchase</button>
      </div>
      <p className="muted">Test funds only. The signed post-quantum analysis and mitigation plan appears in My analyses with its receipt, next to the ones your connected agents buy.</p>
    </section>
  );
}

export default function Wallets() {
  return (
    <section id="wallets-panel" className="panel">
      <h2>Wallets</h2>
      <p>A linked wallet can sign in to this account and pay for analyses from this page. Your analyses stay in the account. Connected agents keep their own paying wallet and their own revocable credential.</p>
      <ul id="wallet-list"></ul>
      <p id="wallets-empty" className="muted">No wallet is linked to this account yet.</p>
      <button id="link-wallet" type="button" className="secondary">Link a wallet</button>
      <p id="wallets-status" role="status"></p>
    </section>
  );
}

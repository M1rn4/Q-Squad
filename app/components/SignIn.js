export default function SignIn() {
  return (
    <section id="auth-panel" className="panel auth-panel">
      <p className="eyebrow">YOUR PRIVATE WORKSPACE</p>
      <h2>Sign in</h2>
      <p>Access your purchased analyses and connect an MCP client. Use a wallet or an access key.</p>
      <button id="wallet-sign-in" type="button">Sign in with wallet</button>
      <p className="muted">One signature proves the wallet is yours. It moves no funds and needs no gas.</p>
      <h3>Use an access key</h3>
      <form id="auth-form">
        <label htmlFor="access-key">Access key</label>
        <input id="access-key" name="password" type="password" autoComplete="current-password" required maxLength={47} spellCheck={false} placeholder="pqk_…" />
        <div className="actions">
          <button id="auth-submit">Sign in</button>
          <button id="create-account" type="button" className="secondary">Create an account</button>
          <button id="recover-toggle" type="button" className="secondary">Recover account</button>
        </div>
      </form>
      <form id="recovery-form" hidden>
        <label htmlFor="recovery-key">Recovery key</label>
        <input id="recovery-key" type="password" autoComplete="off" maxLength={47} required spellCheck={false} placeholder="pqr_…" />
        <p className="muted">Recovery replaces both keys and revokes every session and agent connection. Your analyses stay in your account.</p>
        <button>Recover account</button>
      </form>
      <p id="auth-status" role="status" aria-live="polite"></p>
      <p className="muted">Access uses a randomly generated 256-bit secret. This does not prevent phishing or make the entire connection quantum-proof.</p>
    </section>
  );
}

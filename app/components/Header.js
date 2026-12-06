export default function Header() {
  return (
    <header>
      <a href="/" className="brand"><img src="/logo.png" alt="" width="34" height="34" />Q-Squad</a>
      <nav id="account-nav" hidden>
        <a href="/reports">My analyses</a>
        <a href="/connect">Connect an agent</a>
        <span id="account-id"></span>
        <button id="sign-out" className="secondary">Sign out</button>
      </nav>
      <span id="environment-badge" className="badge">POST-QUANTUM ANALYSIS · TESTNET</span>
    </header>
  );
}

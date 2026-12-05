export default function AccountSecurity() {
  return (
    <section id="account-security" className="panel">
      <h2>Account security</h2>
      <p>Rotate your keys if you suspect they were exposed. This revokes all sessions and agent connections, while preserving your analyses.</p>
      <form id="rotate-keys-form">
        <label htmlFor="current-access-key">Current access key</label>
        <div className="inputrow">
          <input id="current-access-key" type="password" autoComplete="current-password" required maxLength={47} spellCheck={false} />
          <button className="secondary">Rotate account keys</button>
        </div>
      </form>
      <p id="security-status" role="status"></p>
    </section>
  );
}

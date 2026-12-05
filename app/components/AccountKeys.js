export default function AccountKeys() {
  return (
    <section id="credentials-panel" className="panel auth-panel" hidden>
      <p className="eyebrow">SHOWN ONCE</p>
      <h2>Save your account keys</h2>
      <p id="credentials-description"></p>
      <label htmlFor="new-access-key">Access key · use this to sign in</label>
      <textarea id="new-access-key" readOnly autoComplete="off" spellCheck={false}></textarea>
      <label htmlFor="new-recovery-key">Recovery key · store separately</label>
      <textarea id="new-recovery-key" readOnly autoComplete="off" spellCheck={false}></textarea>
      <p className="muted">Save the access key in your password manager. Keep the recovery key in a separate safe place. If you lose both keys, we cannot restore access. Never give either key to an agent.</p>
      <button id="download-keys" className="secondary">Download account keys</button>
      <label className="checkbox"><input id="keys-saved" type="checkbox" /> I have saved both keys securely.</label>
      <button id="saved-sign-in" disabled>Continue to My analyses</button>
      <p id="credentials-status" role="status"></p>
    </section>
  );
}

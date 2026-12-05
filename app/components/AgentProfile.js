export default function AgentProfile() {
  return (
    <section id="agent-profile" className="panel" hidden>
      <p className="eyebrow">HIRE THIS AGENT · READ LIVE FROM ENS</p>
      <h2 id="agent-profile-name"></h2>
      <p>Another agent needs only this name. Where the service lives, which keys sign its analyses and which account gets paid are read from its ENS records on Ethereum Sepolia. The account that gets paid is a ParticleCS governed account on Base Sepolia.</p>
      <dl id="agent-profile-details" className="identity-details"></dl>
      <p id="agent-profile-status" className="muted" role="status"></p>
      <p className="muted">Machine-readable: <a href="/api/agent">/api/agent</a> · <a href="/.well-known/agent-card.json">/.well-known/agent-card.json</a></p>
    </section>
  );
}

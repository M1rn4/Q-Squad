export default function ConnectedAgents() {
  return (
    <section id="connected-agents" className="panel">
      <h2>Connected agents</h2>
      <p>Each credential can create and read analyses in your account for up to 30 days. Revoke it here to stop new requests.</p>
      <ul id="agent-list"></ul>
      <form id="agent-token-form">
        <label htmlFor="agent-name">Agent name</label>
        <div className="inputrow">
          <input id="agent-name" placeholder="My MCP client" maxLength={80} required />
          <button>Create API token</button>
        </div>
      </form>
      <div id="token-result" hidden>
        <label htmlFor="agent-token">New API token · shown once</label>
        <textarea id="agent-token" readOnly spellCheck={false} aria-label="New API token"></textarea>
        <p className="muted">Store it in your client’s secret configuration. For manual HTTP MCP connections, send it in the Authorization: Bearer header. This local linking flow is not OAuth.</p>
      </div>
      <p id="agent-status" role="status"></p>
    </section>
  );
}

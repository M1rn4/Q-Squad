export default function ConnectAgent() {
  return (
    <section id="connect-panel" className="panel">
      <div className="sectionhead">
        <h2>Connect an agent</h2>
        <a href="#connected-agents">Manage connections</a>
      </div>
      <p>Run the connection command in your terminal, then review and approve its code here. Analyses from that client will appear in your account.</p>
      <code id="connection-command" className="command">npx q-squad connect client.json</code>
      <form id="connection-form">
        <label htmlFor="connection-code">Connection code</label>
        <div className="inputrow">
          <input id="connection-code" placeholder="10-character code" maxLength={10} autoComplete="off" required />
          <button>Review connection</button>
        </div>
      </form>
      <div id="connection-review" hidden>
        <p id="connection-description"></p>
        <button id="approve-connection">Approve connection</button>
      </div>
      <p id="connection-status" role="status"></p>
    </section>
  );
}

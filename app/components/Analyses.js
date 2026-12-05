export default function Analyses() {
  return (
    <section id="reports-dashboard">
      <div className="sectionhead">
        <h2>My analyses</h2>
        <button id="refresh-reports" className="secondary">Refresh</button>
      </div>
      <p>Private analyses from the web, CLI, SDK and connected MCP clients.</p>
      <div className="panel table-scroll">
        <table>
          <thead>
            <tr><th>Resource</th><th>Created</th><th>Source</th><th>Levels</th><th></th></tr>
          </thead>
          <tbody id="report-history"></tbody>
        </table>
        <p id="history-empty">No analyses yet. Analyze a resource or ask your connected agent to run one.</p>
      </div>
      <button id="more-reports" className="secondary" hidden>Load more</button>
    </section>
  );
}

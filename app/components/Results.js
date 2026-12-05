import Evidence from './Evidence';

export default function Results() {
  return (
    <section id="results" hidden>
      <div className="sectionhead">
        <h2>Analysis evidence</h2>
        <a id="download" download="q-squad-analysis.json">Download JSON</a>
      </div>
      <div id="metrics" className="metrics"></div>
      <Evidence />
      <section className="panel recommendations" aria-labelledby="recommendations-heading">
        <div className="recommendation-header">
          <h3 id="recommendations-heading">Recommendations</h3>
          <button type="button" id="copy-recommendations" className="secondary" hidden>Copy remediation steps</button>
        </div>
        <p id="recommendations-empty" className="muted"></p>
        <div id="recommendation-list"></div>
        <p id="recommendation-copy-status" role="status" className="muted"></p>
      </section>
      <div className="panel">
        <h3>Verify analysis</h3>
        <label htmlFor="trusted-key">Trusted Ed25519 key fingerprint</label>
        <div className="inputrow">
          <input id="trusted-key" spellCheck={false} />
          <button id="verify">Verify both signatures</button>
        </div>
        <label htmlFor="trusted-pq-key">Trusted SLH-DSA key fingerprint</label>
        <input id="trusted-pq-key" spellCheck={false} />
        <p className="muted">The initial fingerprints come from this service. For independent trust, compare both with the terminal or pin known keys.</p>
        <p id="verification" role="status"></p>
      </div>
      <div className="panel table-scroll">
        <table>
          <thead>
            <tr><th>Check</th><th>Status</th><th>Evidence</th></tr>
          </thead>
          <tbody id="checks"></tbody>
        </table>
      </div>
      <details>
        <summary>Structured details</summary>
        <pre id="report"></pre>
      </details>
    </section>
  );
}

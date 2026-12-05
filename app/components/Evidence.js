export default function Evidence() {
  return (
    <>
      <article id="payment-receipt" className="panel" hidden>
        <h3>Payment confirmed</h3>
        <p id="payment-details"></p>
        <a id="payment-transaction" target="_blank" rel="noopener noreferrer">View settlement on BaseScan</a>
      </article>
      <article id="backup-panel" className="panel" hidden>
        <h3>Encrypted backup (.age)</h3>
        <p><code>.age</code> is a file format for encrypting data such as exports and backups. Its header records how each recipient can unlock the file key.</p>
        <dl id="backup-details" className="identity-details"></dl>
        <p className="muted">This analysis inspects the header. Restoring the backup and authenticating its contents require a local recovery key.</p>
      </article>
      <article id="evaluation-panel" className="panel" hidden>
        <h3>Seller’s decision</h3>
        <p>Before signing, the specialist’s model chose whether to run one extra check. Its choice, its reason and the result are part of the signed analysis.</p>
        <dl id="evaluation-details" className="identity-details"></dl>
      </article>
      <article id="specialist-panel" className="panel" hidden>
        <h3>Specialist identity and treasury</h3>
        <p>The specialist’s ENS identity was read on Ethereum Sepolia. The account it is paid at comes from its ENS payment records and is a ParticleCS governed account.</p>
        <dl id="specialist-details" className="identity-details"></dl>
      </article>
      <article id="identity-panel" className="panel" hidden>
        <h3>ERC-8004 identity</h3>
        <p>The agent’s registration NFT and its ENS association were read from the configured blockchain.</p>
        <dl id="identity-details" className="identity-details"></dl>
      </article>
      <article id="treasury-panel" className="panel" hidden>
        <h3>ParticleCS governed treasury</h3>
        <p>Factory lineage and administrator roles observed on chain.</p>
        <div id="treasury-details"></div>
      </article>
      <article id="repository-panel" className="panel" hidden>
        <h3>Luxor build evidence</h3>
        <dl id="repository-details" className="identity-details"></dl>
        <p className="muted">The analyzer signs these observations. Hardware attestation is unavailable.</p>
      </article>
    </>
  );
}

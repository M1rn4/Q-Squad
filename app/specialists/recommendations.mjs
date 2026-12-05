const rules = {
  backup_key_wrapping_classical: {
    priority: 'high', kind: 'fix', title: 'Re-encrypt this backup for hybrid recipients',
    finding: 'The age header contains an X25519 recipient. That classical path can unwrap the file key on its own.',
    action: 'Generate hybrid ML-KEM-768 + X25519 recipients with age. Re-encrypt retained backups locally for the new recipients and review copies made with the old keys.',
    verification: 'Inspect the new header and run a local restore test before replacing older copies under your retention policy.',
  },
  backup_key_wrapping_inconclusive: {
    priority: 'medium', kind: 'review', title: 'Review the recipient key protection',
    finding: 'The analysis could not classify every file-key wrapping method.',
    action: 'Identify the tools and recipient types used to encrypt the backup.',
    verification: 'Confirm the supported wrapping schemes and run a local restore test.',
  },
  backup_key_wrapping_hybrid: {
    priority: 'low', kind: 'verify', title: 'Confirm a local restore',
    finding: 'The sampled header lists ML-KEM-768 + X25519 wrapping for every recipient.',
    action: 'Keep the hybrid recipients configured for future backups and store recovery keys separately.',
    verification: 'Restore a copy with the recovery key in your own environment and compare it against the expected data.',
  },
  backup_classical_copy_retained: {
    priority: 'medium', kind: 'review', title: 'Retire the classical copy of this backup',
    finding: 'Another registered copy of this backup still wraps its file key with X25519 only. Anyone who kept that copy can attack the classical path later.',
    action: 'Find every retained copy made for the old recipients. Delete them under your retention policy or re-encrypt them for the hybrid recipients.',
    verification: 'Compare the SHA-256 of each retained copy with the hybrid copy listed in this analysis and inspect its header.',
  },
  backup_hybrid_copy_available: {
    priority: 'medium', kind: 'fix', title: 'Switch restores to the hybrid copy',
    finding: 'A copy of this backup with ML-KEM-768 + X25519 wrapping is already registered.',
    action: 'Run a local restore test from the hybrid copy, point restore procedures at it and retire the classical copy.',
    verification: 'Restore from the hybrid copy and compare the result with the expected data.',
  },
  certificate_key_classical: {
    priority: 'low', kind: 'review', title: 'Track post-quantum certificates for this host',
    finding: 'The certificate the server presents proves its identity with a classical public key. A quantum-capable attacker could forge that proof. Traffic recorded today is not exposed by it.',
    action: 'Ask the certificate authority or CDN that issues this certificate when ML-DSA certificates will be offered. Keep certificate lifetimes short and renewal automated so the key type can change without downtime.',
    verification: 'Read the certificate again after a renewal and confirm its public key algorithm.',
  },
  hsts_missing_or_disabled: {
    priority: 'medium', kind: 'fix', title: 'Enable HSTS on HTTPS responses',
    finding: 'The sampled HTTPS response did not advertise a valid positive HSTS max-age.',
    action: 'Add Strict-Transport-Security at the CDN, reverse proxy, or web server that serves this host. Start with max-age=86400 and increase it after testing. Confirm HTTPS on all subdomains before adding includeSubDomains.',
    verification: 'Re-scan the same URL and confirm the HTTPS response includes Strict-Transport-Security with a positive max-age.',
  },
  http_not_observed: {
    priority: 'medium', kind: 'verify', title: 'Verify the HTTPS response headers',
    finding: 'The scanner could not observe an HTTPS response to check HSTS.',
    action: 'Check that the public URL is reachable and that the CDN or origin responds to HEAD requests.',
    verification: 'Re-scan the same URL and confirm the HSTS check reports an observed response.',
  },
  tls13_not_negotiated: {
    priority: 'medium', kind: 'verify', title: 'Confirm TLS 1.3 at the public edge',
    finding: 'This probe did not complete a TLS 1.3 handshake.',
    action: 'Check the certificate, DNS route, and TLS policy for the public hostname. Enable TLS 1.3 at the CDN or server where TLS terminates if it is disabled.',
    verification: 'Re-scan the hostname and confirm TLS 1.3 negotiates with certificate validation enabled.',
  },
  hybrid_group_not_observed: {
    priority: 'high', kind: 'fix', title: 'Enable post-quantum key exchange',
    finding: 'The endpoint did not complete a TLS 1.3 handshake that offered the X25519MLKEM768 hybrid group. Traffic protected only by classical key exchange can be recorded today and decrypted later by a quantum-capable attacker.',
    action: 'Turn on X25519MLKEM768 where TLS terminates: enable it at the CDN, or update the TLS library to a release that supports it (OpenSSL 3.5 or later, BoringSSL, Go 1.24 or later). Keep X25519 as the fallback for older clients.',
    verification: 'Re-scan the URL and confirm that a TLS 1.3 handshake negotiating X25519MLKEM768 is reported.',
  },
  tls12_negotiated: {
    priority: 'low', kind: 'review', title: 'Review TLS 1.2 compatibility',
    finding: 'The public endpoint also accepted a TLS 1.2 connection.',
    action: 'Inventory clients that still need TLS 1.2. If your policy and clients allow it, test setting TLS 1.3 as the minimum before rolling out the change.',
    verification: 'After changing the minimum, test required clients and confirm that TLS 1.3 still connects and the TLS 1.2 probe no longer connects.',
  },
  incomplete_endpoint_observation: {
    priority: 'medium', kind: 'verify', title: 'Repeat the public endpoint check',
    finding: 'The scan did not obtain enough endpoint observations to assess HTTPS.',
    action: 'Confirm the URL resolves publicly, accepts HTTPS on port 443, and presents a valid certificate for its hostname.',
    verification: 'Re-scan the exact URL and check for recorded TLS and HTTP observations.',
  },
  ens_registration_record_missing: {
    priority: 'medium', kind: 'fix', title: 'Publish the agent registration in ENS',
    finding: 'The ENS resolver is missing the record for the configured ERC-8004 registration.',
    action: 'Use the authorized ENS resolver account to publish the ENSIP-25 reference for the agent chain, registry address, and token ID.',
    verification: 'Resolve the name again and check that the analysis verifies the ENS and ERC-8004 association in both directions.',
  },
  registry_ens_claim_mismatch: {
    priority: 'medium', kind: 'fix', title: 'Correct the ENS name in the agent metadata',
    finding: 'The ERC-8004 metadata did not claim the scanned ENS name.',
    action: 'Confirm the intended name and agent ID, then have the registry token owner update the ENS service entry in the registration metadata.',
    verification: 'Re-scan the name and confirm the ENS reference and ERC-8004 metadata agree.',
  },
  registry_registration_mismatch: {
    priority: 'medium', kind: 'fix', title: 'Correct the ERC-8004 registration reference',
    finding: 'The registry address or agent ID in the metadata did not match the configured registration.',
    action: 'Have the registry token owner correct the chain, registry address, and agent ID in the registration metadata.',
    verification: 'Re-scan the ENS name and confirm the identity check passes.',
  },
  public_ecdsa_signature_observed: {
    priority: 'high', kind: 'review', title: 'Review the exposed wallet signing key',
    finding: 'The scanner observed an ECDSA signature or a transaction from this wallet.',
    action: 'Inventory assets and permissions tied to the address. Plan a migration to approved signing controls and rehearse recovery with test assets.',
    verification: 'Confirm the intended signers, permissions, and recovery behavior on the replacement account before moving assets.',
  },
  admin_transaction_observed: {
    priority: 'high', kind: 'review', title: 'Review exposed treasury administrators',
    finding: 'At least one administrator address has sent an on-chain transaction.',
    action: 'Review the addresses in the governance evidence. Use the treasury recovery policy to plan any role changes, and rehearse the approval and rejection paths with test assets.',
    verification: 'Read back the current roles from the contract and verify both permitted and rejected actions in the test environment.',
  },
  classical_ed25519_import_observed: {
    priority: 'high', kind: 'review', title: 'Plan post-quantum signing for the Ed25519 path',
    finding: 'The approved revision imports an Ed25519 private signing key. Ed25519 relies on elliptic-curve cryptography.',
    action: 'Trace the affected signing and verification flows. Add algorithm versioning and evaluate an ML-DSA implementation for a staged migration.',
    verification: 'Test versioned signatures with both existing clients and ML-DSA verifiers before changing production signing policy.',
  },
  classical_ed25519_test_fixture_observed: {
    priority: 'high', kind: 'review', title: 'Inventory Ed25519 usage in your application',
    finding: 'The sampled test module exercises Ed25519 signatures. This evidence applies to the sampled file.',
    action: 'Identify where your application creates or verifies Ed25519 signatures. Evaluate an ML-DSA path with versioned signature formats.',
    verification: 'Add application compatibility tests for the new signature format and verify the migration with real consumers.',
  },
  isolated_python_compilation_failed: {
    priority: 'medium', kind: 'fix', title: 'Fix the isolated compilation failure',
    finding: 'The Python bytecode compiler did not complete successfully for this revision.',
    action: 'Check syntax and the supported Python version in a disposable development environment.',
    verification: 'Re-run the approved offline compilation and compare the resulting artifact digest.',
  },
};

const priorityOrder = { high: 0, medium: 1, low: 2 };

export function buildRecommendations(sources) {
  const recommendations = new Map();
  for (const { target, checks } of sources) {
    for (const check of checks) {
      if (!Object.hasOwn(rules, check.reason)) continue;
      const key = JSON.stringify([target.type, target.value, check.id]);
      recommendations.set(key, { checkId: check.id, target, ...rules[check.reason] });
    }
  }
  return [...recommendations.values()].sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
}

export function addRecommendation(recommendations, { target, checkId, reason, source }) {
  if (!Object.hasOwn(rules, reason)) return recommendations;
  return [...recommendations, { checkId, target, ...rules[reason], source }].sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
}

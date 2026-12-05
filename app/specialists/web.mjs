import tls from 'node:tls';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked4 = new BlockList(), blocked6 = new BlockList();
const hybridGroup = 'X25519MLKEM768';
const curves = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' };
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked4.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32]]) blocked6.addSubnet(ip, bits, 'ipv6');
export const isPublicAddress = ip => isIP(ip) === 4 ? !blocked4.check(ip, 'ipv4') : isIP(ip) === 6 ? !blocked6.check(ip, 'ipv6') : false;

async function resolveTarget(value, { allowPrivateHosts = [], allowPrivateOrigins, ca, timeout = 4000 } = {}) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = allowPrivateOrigins ? allowPrivateOrigins.includes(url.origin) : allowPrivateHosts.includes(host);
  if (url.protocol !== 'https:' || url.username || url.password || (!local && url.port && url.port !== '443')) throw new Error('unsafe_scan_target');
  let lookupTimer;
  const records = await Promise.race([
    lookup(host, { all: true }),
    new Promise((_, reject) => { lookupTimer = setTimeout(() => reject(new Error('dns_timeout')), timeout); }),
  ]).finally(() => clearTimeout(lookupTimer));
  if (!records.length || (!local && records.some(r => !isPublicAddress(r.address)))) throw new Error('private_scan_target');
  const pinned = records.find(record => record.family === 4) ?? records[0];
  return { url, host, timeout, options: { host: pinned.address, port: Number(url.port || 443), servername: host, ca, rejectUnauthorized: true } };
}

export async function scanWeb(value, settings) {
  const { url, timeout, options } = await resolveTarget(value, settings);
  const handshake = (version, group) => new Promise(resolve => {
    let socket;
    try {
      socket = tls.connect({ ...options, minVersion: version, maxVersion: version, ...(group ? { ecdhCurve: group } : {}) });
    } catch {
      resolve({ connected: false });
      return;
    }
    const timer = setTimeout(() => socket.destroy(new Error('scan_timeout')), timeout);
    const done = result => { clearTimeout(timer); socket.destroy(); resolve(result); };
    socket.once('secureConnect', () => done({ connected: true, version: socket.getProtocol(), group: socket.getEphemeralKeyInfo()?.name ?? null }));
    socket.once('error', () => done({ connected: false }));
  });
  const headers = new Promise(resolve => {
    const req = https.request({ ...options, method: 'HEAD', path: `${url.pathname}${url.search}`, headers: { Host: url.host, 'User-Agent': 'q-squad-scanner/0.1' }, timeout }, res => {
      const header = res.headersDistinct['strict-transport-security']?.[0];
      const maxAges = header?.split(';').map(value => value.trim()).filter(value => /^max-age(?:\s*=|$)/i.test(value)) ?? [];
      const match = maxAges.length === 1 ? /^max-age\s*=\s*(?:([0-9]+)|"([0-9]+)")$/i.exec(maxAges[0]) : null;
      const maxAge = match?.[1] ?? match?.[2];
      res.destroy(); resolve({ observed: true, enabled: maxAge !== undefined && BigInt(maxAge) > 0n });
    });
    req.once('timeout', () => req.destroy(new Error('timeout')));
    req.once('error', () => resolve({ observed: false }));
    req.end();
  });
  const [v13, v12, hsts] = await Promise.all([handshake('TLSv1.3'), handshake('TLSv1.2'), headers]);
  const defaultHybrid = v13.group?.toUpperCase() === hybridGroup;
  const hybrid = defaultHybrid || (await handshake('TLSv1.3', hybridGroup)).connected;
  return [
    { id: 'web.tls.v13', status: v13.connected || hybrid ? 'pass' : 'not_observed', reason: v13.connected || hybrid ? 'tls13_negotiated' : 'tls13_not_negotiated' },
    { id: 'web.tls.hybrid_kex', status: hybrid ? 'pass' : 'not_observed', reason: hybrid ? 'hybrid_group_negotiated' : 'hybrid_group_not_observed',
      evidence: { defaultGroup: v13.group ?? null, ...(hybrid ? { group: hybridGroup, probe: defaultHybrid ? 'default' : 'hybrid_only' } : {}) } },
    { id: 'web.tls.tls12_fallback', status: v12.connected ? 'pass' : 'not_observed', reason: v12.connected ? 'tls12_negotiated' : 'tls12_not_negotiated' },
    { id: 'web.http.hsts', status: hsts.observed ? (hsts.enabled ? 'pass' : 'fail') : 'not_observed', reason: hsts.observed ? (hsts.enabled ? 'hsts_enabled' : 'hsts_missing_or_disabled') : 'http_not_observed' },
  ];
}

export async function inspectCertificateKey(value, settings) {
  const { host, timeout, options } = await resolveTarget(value, settings);
  const certificate = await new Promise((resolve, reject) => {
    const socket = tls.connect(options);
    const timer = setTimeout(() => socket.destroy(new Error('scan_timeout')), timeout);
    socket.once('secureConnect', () => { clearTimeout(timer); const peer = socket.getPeerX509Certificate(); socket.destroy(); resolve(peer); });
    socket.once('error', error => { clearTimeout(timer); reject(error); });
  });
  if (!certificate) throw new Error('certificate_not_observed');
  const key = certificate.publicKey, details = key.asymmetricKeyDetails ?? {};
  const postQuantum = /^(ml-dsa|slh-dsa)/.test(key.asymmetricKeyType);
  return {
    reason: postQuantum ? 'certificate_key_post_quantum' : 'certificate_key_classical',
    host, keyType: key.asymmetricKeyType, keySize: details.modulusLength ?? null, curve: curves[details.namedCurve] ?? details.namedCurve ?? null,
    signatureAlgorithm: certificate.signatureAlgorithm ?? null,
    issuer: certificate.issuer.split('\n').filter(part => /^(O|CN)=/.test(part)).join(', '),
    validTo: certificate.validToDate.toISOString(), fingerprint256: certificate.fingerprint256,
  };
}

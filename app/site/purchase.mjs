import { BASE_SEPOLIA_NETWORK, BASE_SEPOLIA_USDC, TEST_PRICE } from '../../payments/testnet.mjs';
import { readPayee } from './ens.mjs';
import { connectWallet, connectedWallet, sameWallet, shortWallet, signTransfer, tokenBalance, usePaymentChain, watchWallet } from './wallet.mjs';

export const purchaseMessages = {
  wallet_not_found: 'No wallet was found in this browser. Open this page in a browser with an EVM wallet, or use an access key.',
  wallet_request_rejected: 'You cancelled the request in your wallet.',
  wallet_request_pending: 'Your wallet already has a request open. Finish it there first.',
  wallet_request_failed: 'Your wallet could not complete the request.',
  wallet_account_unavailable: 'Your wallet did not share an account.',
  wallet_challenge_unexpected: 'The sign-in message did not match this site, so it was not signed.',
  wallet_challenge_expired: 'The sign-in message expired. Try again.',
  wallet_signature_invalid: 'The signature could not be verified. Use a standard wallet account and try again.',
  wallet_signature_unsupported: 'This wallet returned a signature format that is not supported yet. Use a standard wallet account.',
  wallet_linked_to_another_account: 'This wallet is already linked to another account.',
  wallet_account_has_connected_agents: 'This wallet already has its own account with connected agents, so it cannot be linked here.',
  wallet_wrong_network: 'Switch your wallet to Base Sepolia to continue.',
  wallet_balance_unreadable: 'Your wallet could not read the test USDC balance on Base Sepolia.',
  payer_wallet_not_linked: 'The paying wallet is not linked to this account. Link it, then pay again.',
  payment_offer_unexpected: 'The quote did not match the price, token, network or ENS recipient shown here, so nothing was signed.',
  payment_resource_conflict: 'This payment was already used for another purchase. Nothing new was charged.',
  payment_not_verified: 'The payment was not accepted and nothing was charged. You can authorize a new one.',
  invalid_testnet_payment: 'The payment was not accepted and nothing was charged. You can authorize a new one.',
  purchase_recovery_pending: 'The analysis for this payment is not ready yet.',
  backup_target_not_allowed: 'Paid analyses are limited to the approved targets for now.',
  repository_target_not_allowed: 'Paid analyses are limited to the approved targets for now.',
};

const kinds = {
  web: { accepts: target => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(target) && !/\.eth$/i.test(target), canonical: target => `https://${target}/`,
    scope: 'TLS 1.3, hybrid post-quantum key exchange, TLS 1.2 fallback and HSTS on the public domain. The specialist’s model may add one certificate check. Only the domain is analyzed.' },
  repo: { accepts: target => target.startsWith('https://github.com/'), canonical: target => target,
    scope: 'One sampled source file is built inside an isolated VM with networking closed and checked for classical signatures. No hardware attestation.' },
  backup: { accepts: target => target.startsWith('backup:'), canonical: target => target,
    scope: 'The header of an encrypted .age backup: how each recipient unlocks the file key, classical or hybrid. The specialist’s model may compare the registered copies.' },
};
const targetKey = 'q-squad.purchase.target', orderKey = 'q-squad.purchase.order';
const read = key => { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { value ? sessionStorage.setItem(key, JSON.stringify(value)) : sessionStorage.removeItem(key); } catch { return; } };
const units = amount => `${Number(amount) / 1e6} test USDC`;
const settled = receipt => { try { return JSON.parse(atob(receipt)).transaction; } catch { return null; } };
const anchor = (href, text) => Object.assign(document.createElement('a'), { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });

export function startPurchase({ $, request, explain, session, signIn, showReport, loadHistory, service, profile }) {
  let kind, agent, checkout, wallet = null, quote = null, busy = false;
  const payees = new Map();
  const target = () => $('purchase-target').value;
  const linked = () => Boolean(wallet && session().wallets.some(item => sameWallet(item, wallet)));
  const hired = () => {
    const entry = agent.fleet?.specialists?.find(item => item.handles.includes(kind));
    return entry ? { name: entry.name, agentId: entry.agentId, verified: entry.hireable === true, reason: entry.reason }
      : { name: agent.name, agentId: agent.identity.agentId, verified: agent.identity.status === 'pass', reason: agent.identity.reason };
  };
  const payee = () => {
    const found = payees.get(hired().name);
    return found?.payTo && sameWallet(found.payTo, checkout.recipient) ? found : null;
  };
  const say = (text, link) => {
    $('purchase-status').replaceChildren(text);
    if (link) $('purchase-status').append(' ', anchor(link.href, link.text));
  };

  function render() {
    if (!checkout) return;
    const { user } = session(), specialist = hired(), found = payees.get(specialist.name), known = payee(), waiting = read(orderKey);
    for (const button of $('purchase-kinds').children) {
      button.setAttribute('aria-checked', String(button.dataset.kind === kind));
      button.className = button.dataset.kind === kind ? '' : 'secondary';
      button.disabled = busy || !checkout.targets.some(kinds[button.dataset.kind].accepts);
    }
    $('purchase-target').disabled = busy;
    $('purchase-details').replaceChildren();
    for (const [label, text, href] of [
      ['Scope', kinds[kind].scope],
      ['Specialist', `${specialist.name} · ERC-8004 agent #${specialist.agentId} · ${specialist.verified ? 'identity verified in ENS' : `not verified in ENS (${specialist.reason}) · orders refused`}`],
      ['Price', `${units(checkout.amount)} on Base Sepolia · x402 · no ETH needed`],
      ['Paid to', known?.payTo ?? (found?.payTo ? `${found.payTo} · not the recipient this service quotes` : 'Not read yet'), known && `https://sepolia.basescan.org/address/${known.payTo}`],
    ]) {
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = label; detail.append(href ? anchor(href, text) : text);
      $('purchase-details').append(term, detail);
    }
    $('purchase-ens').textContent = known ? `Recipient read in this browser from the ENS payment record of ${known.name} · Ethereum Sepolia block ${known.block}.`
      : found?.payTo ? 'ENS publishes a different recipient than this service quotes, so payment is not offered.'
      : found?.failed ? 'ENS could not be read from this browser, so payment is not offered.' : `Reading the payment record of ${specialist.name} from ENS…`;
    $('purchase-ens-retry').hidden = !found?.failed && !(found?.payTo && !known);
    const account = user ? `account ${user.id.slice(0, 8)}` : '';
    $('purchase-session').textContent = !user ? '1 · Sign in. One signature opens your session and moves no funds.'
      : !wallet ? `1 · Signed in to ${account}. Connect the wallet that will pay. A wallet new to this account is linked with one signature.`
      : linked() ? `1 · Signed in to ${account} · paying wallet ${shortWallet(wallet)}`
      : `1 · Wallet ${shortWallet(wallet)} is not linked to ${account}. Link it with one signature.`;
    $('purchase-sign-in').textContent = !user ? 'Sign in with wallet' : wallet ? 'Link this wallet' : 'Connect wallet';
    $('purchase-sign-in').hidden = Boolean(user) && linked();
    $('purchase-sign-in').disabled = busy;
    $('purchase-quote').textContent = quote?.resource === target() ? `2 · Quote kept: ${units(quote.offer.amount)} to ${shortWallet(quote.offer.payTo)} for ${quote.resource}.`
      : '2 · Authorize exactly the quoted amount with a second signature.';
    $('purchase-pay').textContent = `Pay ${units(checkout.amount)}`;
    $('purchase-pay').disabled = busy || !user || !linked() || !known || !specialist.verified || !target() || Boolean(waiting);
    $('purchase-resume').hidden = !waiting;
    $('purchase-resume-button').disabled = busy;
    if (waiting) $('purchase-resume-text').textContent = `A payment for ${waiting.resource} was signed with ${shortWallet(waiting.payment.payload.authorization.from)} at ${new Date(waiting.signedAt).toLocaleTimeString('en-US')} and its analysis has not arrived. Resume to recover that same order. You will not sign or pay again.`;
  }

  async function loadPayee(again) {
    const { name } = hired(), found = payees.get(name);
    if (found && !(again && (found.failed || found.payTo))) return;
    payees.set(name, {}); render();
    payees.set(name, await readPayee(name, { network: BASE_SEPOLIA_NETWORK, asset: BASE_SEPOLIA_USDC }).catch(() => ({ failed: true })));
    render();
  }

  function choose(next, preferred) {
    kind = next;
    const options = checkout.targets.filter(kinds[kind].accepts);
    $('purchase-target').replaceChildren(...options.map(value => new Option(value)));
    if (options.includes(preferred)) $('purchase-target').value = preferred;
    write(targetKey, { kind, target: target() });
    render(); loadPayee();
  }

  function accept(required, resource, payTo) {
    const offer = Array.isArray(required?.accepts) && required.accepts.length === 1 ? required.accepts[0] : null;
    const fits = required?.x402Version === 2 && required.resource?.url === `${location.origin}/scan` &&
      String(required.resource.description).endsWith(` ${kinds[kind].canonical(resource)}`) &&
      offer?.scheme === 'exact' && offer.network === BASE_SEPOLIA_NETWORK && sameWallet(offer.asset, BASE_SEPOLIA_USDC) && sameWallet(offer.payTo, payTo) &&
      offer.amount === checkout.amount && /^[1-9]\d{0,17}$/.test(offer.amount) && BigInt(offer.amount) <= BigInt(TEST_PRICE) &&
      offer.extra?.name === 'USDC' && offer.extra.version === '2' && offer.extra.assetTransferMethod === 'eip3009' &&
      Number.isInteger(offer.maxTimeoutSeconds) && offer.maxTimeoutSeconds >= 1 && offer.maxTimeoutSeconds <= 300;
    if (!fits) throw new Error('payment_offer_unexpected');
    return offer;
  }

  async function finish(envelope, receipt) {
    write(orderKey, null);
    showReport(envelope);
    const transaction = settled(receipt) ?? envelope.report.payment.transaction;
    say(`Paid ${units(envelope.report.payment.amount)}. Analysis ${envelope.report.id} is signed and saved in My analyses.`,
      /^0x[0-9a-f]{64}$/i.test(transaction) ? { href: `https://sepolia.basescan.org/tx/${transaction}`, text: 'View the settlement on BaseScan' } : null);
    $('results').scrollIntoView({ behavior: 'smooth' });
    await loadHistory();
  }

  async function deliver(order, resumed) {
    const body = JSON.stringify({ resource: order.resource, profile: 'full' });
    const headers = { 'Content-Type': 'application/json', 'PAYMENT-SIGNATURE': btoa(JSON.stringify(order.payment)) };
    for (const wait of [0, 3, 6, 10, 15, 20, 30, 30, 30, 30]) {
      say(wait || resumed ? 'Recovering this purchase with the payment you already signed. No new signature is needed…' : 'Payment signed. The specialist is running the analysis…');
      await new Promise(resolve => setTimeout(resolve, wait * 1000));
      let response, result;
      try {
        response = await fetch('/scan', { method: 'POST', headers, body, signal: AbortSignal.timeout(90_000) });
        result = await response.json();
      } catch { continue; }
      if (response.ok) return finish(result, response.headers.get('PAYMENT-RESPONSE'));
      if (response.status >= 500 || ['payment_in_progress', 'payment_settlement_unconfirmed', 'payment_verification_unavailable'].includes(result.error)) continue;
      if (![401, 429].includes(response.status)) write(orderKey, null);
      throw Object.assign(new Error(result.error ?? `HTTP ${response.status}`), { status: response.status });
    }
    throw new Error('purchase_recovery_pending');
  }

  async function pay() {
    const resource = target(), { payTo } = payee();
    wallet = await connectWallet();
    if (!linked()) throw new Error('payer_wallet_not_linked');
    if (quote?.resource !== resource) {
      say('Requesting the quote…');
      const required = await request('/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resource, profile: 'full' }) })
        .then(() => { throw new Error('payment_offer_unexpected'); }, error => { if (error.status !== 402) throw error; return error.body; });
      quote = { resource, required, offer: accept(required, resource, payTo) };
      render();
    }
    const { offer, required } = quote;
    say('Checking the network and your test USDC balance…');
    await usePaymentChain();
    const balance = await tokenBalance(offer.asset, wallet);
    if (balance < BigInt(offer.amount)) {
      return say(`${wallet} holds ${units(balance)} on Base Sepolia and this analysis costs ${units(offer.amount)}. Add test USDC to that address and press Pay again. Your target and quote are kept, and no ETH is needed.`,
        { href: 'https://faucet.circle.com/', text: 'Get test USDC from the Circle faucet' });
    }
    const authorization = { from: wallet, to: payTo, value: offer.amount, validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + offer.maxTimeoutSeconds),
      nonce: `0x${[...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('')}` };
    say(`Confirm the payment of ${units(offer.amount)} in your wallet. This signature authorizes that amount only.`);
    const signature = await signTransfer({ asset: offer.asset, name: offer.extra.name, version: offer.extra.version, authorization });
    const order = { account: session().user.id, resource, signedAt: new Date().toISOString(),
      payment: { x402Version: 2, payload: { authorization, signature }, resource: required.resource, accepted: offer } };
    write(orderKey, order); quote = null;
    await deliver(order);
  }

  async function resume() {
    const order = read(orderKey), { user } = session(), payer = order.payment.payload.authorization.from;
    if (!user) return say(`Sign in with wallet ${shortWallet(payer)} first, then resume. You will not pay again.`);
    if (user.id !== order.account) return say(`This payment was signed in another account. Sign in with wallet ${shortWallet(payer)} to resume it.`);
    await deliver(order, true);
  }

  function failed(error) {
    const code = typeof error.code === 'string' ? error.code : error.message;
    const open = read(orderKey) && (error.status === 401 || error.status === 429 || code === 'purchase_recovery_pending');
    if (error.status === 401 && session().user) request('/auth/me').catch(() => {});
    say(`${explain(code)}${open ? ' Your signed payment is kept. Resume it to recover the same order without paying again.'
      : code === 'wallet_request_rejected' ? ` Nothing was charged. Your target${quote ? ' and quote are' : ' is'} kept.` : ''}`);
  }

  async function act(action) {
    if (busy) return;
    busy = true; render();
    try { await action(); } catch (error) { failed(error); }
    finally { busy = false; render(); }
  }

  $('purchase-kinds').onclick = event => {
    const next = event.target.closest('button')?.dataset.kind;
    if (next && next !== kind && !busy) choose(next);
  };
  $('purchase-target').onchange = () => { write(targetKey, { kind, target: target() }); render(); };
  $('purchase-ens-retry').onclick = () => loadPayee(true);
  $('purchase-pay').onclick = () => act(pay);
  $('purchase-resume-button').onclick = () => act(resume);
  $('purchase-sign-in').onclick = () => act(async () => {
    say('Confirm the request in your wallet. Signing in moves no funds.');
    wallet = await signIn();
    say(linked() ? 'Wallet ready. Paying is a separate signature for the quoted amount.' : '');
  });
  watchWallet(address => { wallet = address; render(); });
  Promise.all([service, profile, connectedWallet()]).then(([health, loaded, address]) => {
    if (!health.checkout || !loaded) return;
    checkout = health.checkout; agent = loaded; wallet = address;
    const kept = read(targetKey), available = Object.keys(kinds).filter(name => checkout.targets.some(kinds[name].accepts));
    if (!available.length) return;
    $('purchase-panel').hidden = false;
    choose(available.includes(kept?.kind) ? kept.kind : available[0], kept?.target);
  }).catch(() => {});
  return { sessionChanged: render };
}

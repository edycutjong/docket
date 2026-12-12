// /my — read-only wallet lookup. No wallet library: discovery follows the Wallet Standard (window events) with the legacy
// injected providers (window.phantom.solana, window.solflare, window.backpack.solana, window.solana) as fallback.
// The connect step requests the public key ONLY. The one optional signature is the "count me" message (no transaction).
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const out = $('#my-out');
const say = (html) => { if (out) out.innerHTML = html; };

// ---- wallet discovery ----
const found = new Map(); // name -> { name, icon, connect(): Promise<{address}>, sign(msg): Promise<Uint8Array> }
function addStandard(w) {
  const f = w.features || {};
  if (!f['standard:connect'] || !(w.chains || []).some((c) => String(c).startsWith('solana:'))) return;
  let account = null;
  found.set(w.name, {
    name: w.name, icon: w.icon,
    async connect() {
      const r = await f['standard:connect'].connect();
      account = (r.accounts && r.accounts[0]) || (w.accounts && w.accounts[0]);
      if (!account) throw new Error('no account returned');
      return { address: account.address };
    },
    async sign(msg) {
      const sm = f['solana:signMessage'];
      if (!sm) throw new Error('this wallet cannot sign messages');
      const r = await sm.signMessage({ account, message: msg });
      return r[0].signature;
    },
  });
}
function addLegacy(name, p) {
  if (!p || typeof p.connect !== 'function' || [...found.values()].some((x) => x.name === name)) return;
  found.set(name, {
    name,
    async connect() { const r = await p.connect(); return { address: String((r && r.publicKey) || p.publicKey) }; },
    async sign(msg) { const r = await p.signMessage(msg, 'utf8'); return r.signature || r; },
  });
}
const api = Object.freeze({ register(...ws) { ws.forEach(addStandard); renderWallets(); return () => {}; } });
window.addEventListener('wallet-standard:register-wallet', (e) => { try { e.detail(api); } catch { /* ignore a misbehaving wallet */ } });
try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api })); } catch { /* old browser */ }

let active = null; // the wallet the visitor connected in this page
function renderWallets() {
  const box = $('#wallets');
  if (!box) return;
  [['Phantom', window.phantom && window.phantom.solana], ['Solflare', window.solflare], ['Backpack', window.backpack && window.backpack.solana], ['Browser wallet', window.solana]].forEach(([n, p]) => addLegacy(n, p));
  const list = [...found.values()];
  if (!list.length) { box.innerHTML = '<span class="muted">No Solana wallet extension found in this browser — paste a public address below instead (balances are public).</span>'; return; }
  box.innerHTML = list.map((w, i) => `<button type="button" class="btn btn--wallet" data-w="${i}">${w.icon ? `<img src="${esc(w.icon)}" alt="" width="18" height="18"> ` : ''}Connect ${esc(w.name)}</button>`).join(' ') + '<span class="muted"> read-only — no signature is requested</span>';
}
renderWallets();
addEventListener('load', () => setTimeout(renderWallets, 400)); // injected providers can appear after load

async function lookup(address, refresh) {
  if (!BASE58.test(address)) return say('<div class="admit__card admit__card--err"><p>That is not a Solana address (base58, 32–44 characters).</p></div>');
  say('<p class="muted">Reading the wallet’s balances from CoinGecko…</p>');
  try {
    const res = await fetch('/api/v1/my', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: address }) });
    const j = await res.json();
    if (!res.ok) return say(`<div class="admit__card admit__card--err"><h3>Not looked up</h3><p>${esc(j.message || j.error || 'The request failed.')}</p></div>`);
    if (refresh && location.search.includes(address)) location.reload();
    else location.href = '/my?wallet=' + encodeURIComponent(address);
  } catch {
    say('<div class="admit__card admit__card--err"><p>The server did not answer. Nothing was changed.</p></div>');
  }
}

document.addEventListener('click', async (e) => {
  const wb = e.target.closest && e.target.closest('[data-w]');
  if (wb) {
    const w = [...found.values()][Number(wb.dataset.w)];
    try {
      say(`<p class="muted">Waiting for ${esc(w.name)}… (public key only)</p>`);
      const { address } = await w.connect();
      active = { w, address };
      try { sessionStorage.setItem('docket-wallet-name', w.name); sessionStorage.setItem('docket-wallet', address); } catch { /* private mode */ }
      lookup(address, false);
    } catch (err) {
      say(`<div class="admit__card admit__card--err"><p>${esc(w.name)} did not connect (${esc((err && err.message) || 'declined')}). Nothing was requested beyond the public key.</p></div>`);
    }
  }
  const rf = e.target.closest && e.target.closest('#my-refresh');
  if (rf) lookup(rf.dataset.wallet, true);
});

const form = $('#my-form');
if (form) {
  form.addEventListener('submit', (e) => {
    const v = $('#my-addr').value.trim();
    if (!v) { e.preventDefault(); return say('<p class="muted">Paste a wallet address first.</p>'); }
    e.preventDefault();
    lookup(v, false);
  });
}

// ---- count me (optional signMessage; a message, not a transaction) ----
const cm = $('#countme');
const page = $('[data-wallet]');
if (cm && page) {
  cm.hidden = false;
  const wallet = page.dataset.wallet;
  const b64 = (u8) => btoa(String.fromCharCode(...u8));
  $('#count-me').addEventListener('click', async () => {
    const o = $('#count-out');
    const show = (t, bad) => { o.innerHTML = `<p class="${bad ? 'err' : 'ok'}">${esc(t)}</p>`; };
    // after a page load `active` is gone: try only the wallet the visitor chose before, so a second extension is not prompted
    let pref = null; try { pref = sessionStorage.getItem('docket-wallet-name'); } catch { /* private mode */ }
    const all = [...found.values()];
    const list = pref && all.some((x) => x.name === pref) ? all.filter((x) => x.name === pref) : all;
    if (!list.length) return show('No wallet extension in this browser, so there is nothing to sign with. Looking up a pasted address needs no signature.', true);
    try {
      let w = active && active.address === wallet ? active.w : null;
      if (!w) {
        for (const cand of list) { try { const c = await cand.connect(); if (c.address === wallet) { w = cand; break; } } catch { /* try the next */ } }
      }
      if (!w) return show('None of your connected wallets is this address, so it cannot sign for it.', true);
      show('Asking the server for a message to sign…');
      const n = await (await fetch('/api/v1/my/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet }) })).json();
      if (!n.message) return show(n.error || 'No message was issued.', true);
      const sig = await w.sign(new TextEncoder().encode(n.message));
      const r = await fetch('/api/v1/my/count', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, signature: b64(sig) }) });
      const j = await r.json();
      show(r.ok ? 'Counted. The signature verified on the server (ed25519). Thank you.' : (j.message || 'Not counted.'), !r.ok);
    } catch (err) {
      show('Not signed (' + ((err && err.message) || 'declined') + '). Nothing was recorded.', true);
    }
  });
}

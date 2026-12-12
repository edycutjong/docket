// /about — the landing page. Everything here runs in the visitor's browser on committed evidence:
// the proof bundle for DKT-2026-000088 (evidence/verify/) and the same verify-lib.js the /verify page uses.
// Network: this server's /api/v1/ledger (live strip), one getTransaction from a public Solana RPC, and — only on a visitor's
// action (a sample button, Ctrl/Cmd+Enter or "Send to the Clerk") — a POST of their draft to /api/v1/clerk (stored nowhere).
import { filingHash, getPointer, memoFromTx, memoText, merkleRoot, sameValue, sha256Hex } from '/static/verify-lib.js';

const NO = 'DKT-2026-000088';
const BUNDLE_URL = `/about/evidence/verify/${NO}.bundle.json`;
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : '—');
const sleep = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));
const whenSeen = (el, fn, margin = '0px 0px -15% 0px') => {
  if (!el) return;
  if (!('IntersectionObserver' in window)) return fn();
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
  }, { rootMargin: margin });
  io.observe(el);
};

// ---------- copy ----------
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  const text = document.getElementById(b.dataset.copy)?.textContent ?? '';
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select + copy'; }
  setTimeout(() => (b.textContent = 'Copy'), 1600);
}));

// ---------- the hero sheet: strike, strike, stamp (final state is the default; this only replays it) ----------
if (!still) { const h = $('.hero'); if (h) requestAnimationFrame(() => h.classList.add('play')); }

// ---------- live strip ----------
const live = $('#live');
const ago = (s) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
async function readLive() {
  try {
    const r = await fetch('/api/v1/ledger', { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const hb = j.heartbeat ?? {};
    live.dataset.state = hb.state === 'ok' && hb.age_s < 600 ? 'ok' : 'stale';
    $('#live-msg').textContent = '· read from this server just now';
    const lf = j.last_filing;
    $('#live-a').innerHTML = lf ? `newest filing <a href="/f/${esc(lf.no)}">${esc(lf.no)}</a> (${esc(lf.form)}) at ${esc(String(lf.filed_at).slice(11, 19))} UTC` : 'no filings yet';
    $('#live-b').innerHTML = `<b>${Number(j.filings)}</b> filings · <b>${Number(j.numerals_unbound)}</b> unbound numerals in ${Number(j.audited_filings)} audited`;
    $('#live-c').innerHTML = `<b>${Number(j.anchors_confirmed)}</b> of ${Number(j.anchors_total)} hourly roots confirmed on mainnet · worker heartbeat ${hb.age_s != null ? esc(ago(hb.age_s)) + ' ago' : esc(hb.state ?? 'unknown')}${hb.state && hb.state !== 'ok' ? ` (${esc(hb.state)})` : ''}`;
  } catch {
    live.dataset.state = 'off';
    $('#live-msg').textContent = '· no ledger answered from this copy of the page; the receipts below are the committed snapshot';
  }
}
if (live) { readLive(); setInterval(readLive, 30_000); }

// ---------- receipts count up (numbers are already printed; this replays them once) ----------
whenSeen($('#receipts'), () => {
  if (still) return;
  document.querySelectorAll('[data-count]').forEach((el, i) => {
    const n = Number(el.dataset.count);
    if (!n) return;
    const t0 = performance.now() + i * 90;
    const tick = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 1100));
      el.textContent = String(Math.round(n * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(tick);
    };
    el.textContent = '0';
    requestAnimationFrame(tick);
  });
});

// ---------- the bundle (loaded once, on first need) ----------
let bundleP = null;
const getBundle = () => (bundleP ??= fetch(BUNDLE_URL, { cache: 'no-store' }).then((r) => {
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${BUNDLE_URL}`);
  return r.json();
}));

// ---------- draft 4: the visitor's, ruled by the worker's own gate on the server ----------
const tryIn = $('#try-in');
const tryOut = $('#try-out');
const tryV = $('#try-v');
const tryRun = $('#try-run');
const WHY = {
  DIGIT_IN_PROSE: () => 'A digit in the prose. Figures enter a filing only through slots, filled from stored facts; the Clerk’s answer never carries the digit.',
  NUMBER_WORD: (w) => `“${w}” is a number in words. The Clerk withholds those too, whatever they refer to.`,
  CLAIM_MISMATCH: (w) => `“${w}” is not what the record says. For this event it says only that liquidity was removed: observed, with no verified actor, motive, verdict or advice.`,
  UNKNOWN_SLOT: (w) => `There is no “${w}” fact on this filing, so there is nothing to fill that slot from.`,
  UNBOUND_FACT: (w) => `“${w}” has no stored value on this filing.`,
  OOV_WORD: (w) => `“${w}” has characters the Clerk does not read as plain a–z letters (accents, other scripts, underscores), so it withholds it: a guard against injected text.`,
  UNANCHORED_SENTENCE: () => 'A sentence with no fact slot. Every sentence the model writes must cite at least one stored fact.',
  SCHEMA: () => 'Empty, too long, or a malformed slot.',
};
function strikeWord(text, word) {
  const t = esc(text);
  if (!word) return t;
  const re = new RegExp(`(^|[^\\p{L}])(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=[^\\p{L}]|$)`, 'iu');
  return t.replace(re, (m, a, w) => `${a}<s class="struck">${w}</s>`);
}
function renderFiled(r) {
  let out = '';
  let last = 0;
  for (const sp of r.spans) {
    out += esc(r.text.slice(last, sp.start)) + `<b title="${esc(sp.fact)}">${esc(r.text.slice(sp.start, sp.end))}</b>`;
    last = sp.end;
  }
  return out + esc(r.text.slice(last));
}
async function sendDraft() {
  const text = tryIn.value;
  tryRun.disabled = true;
  tryV.textContent = 'READING…';
  tryV.removeAttribute('data-v');
  try {
    const r = await fetch('/api/v1/clerk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ context: text }) });
    const j = await r.json();
    if (!r.ok || !j.verdict) throw new Error(j.error === 'rate_limited' ? 'Too many tries from this address; wait a minute.' : `HTTP ${r.status}`);
    tryV.textContent = j.verdict === 'filed' ? 'WOULD FILE · DRY RUN' : 'WITHHELD';
    tryV.dataset.v = j.verdict;
    if (j.verdict === 'filed') {
      tryOut.innerHTML = `<div class="tv tv--f"><span class="tv__s">Would file<small>dry run · nothing recorded · ${esc(j.clerk)}</small></span><p class="tv__r">${renderFiled(j.rendered)}</p><p class="tv__w">Every figure above was filled by the Clerk from this filing’s stored facts.</p></div>`;
    } else {
      const why = (WHY[j.reason] ?? (() => j.reason_text ?? ''))(j.word ?? '');
      tryOut.innerHTML = `<div class="tv tv--w"><span class="tv__s">Withheld<small>${esc(j.reason)}</small></span><p class="tv__w">${esc(why)}</p><p class="tv__d">${strikeWord(text, j.word)}</p></div>`;
    }
  } catch (e) {
    tryV.textContent = 'WAITING';
    tryOut.innerHTML = `<div class="tv"><p class="tv__w">The Clerk could not be reached from this copy of the page (${esc(e.message)}). The struck drafts above are the recorded ones.</p></div>`;
  } finally {
    tryRun.disabled = false;
  }
}
if (tryIn && tryRun) {
  tryRun.addEventListener('click', sendDraft);
  tryIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendDraft(); });
  const presets = [...document.querySelectorAll('[data-try]')];
  if (!tryIn.value && presets[0]) tryIn.value = presets[0].dataset.try;
  for (const b of presets) {
    b.setAttribute('aria-pressed', String(b.dataset.try === tryIn.value));
    b.addEventListener('click', () => {
      tryIn.value = b.dataset.try;
      for (const o of presets) o.setAttribute('aria-pressed', String(o === b));
      sendDraft();
    });
  }
  tryIn.addEventListener('input', () => { for (const o of presets) o.setAttribute('aria-pressed', 'false'); });
  // the slot palette is this filing's own fact list, read from the committed bundle (open by default where there is room)
  if (matchMedia('(min-width: 700px)').matches) $('#try-d')?.setAttribute('open', '');
  whenSeen($('#try'), () => getBundle().then((b) => {
    const box = $('#try-slots');
    for (const f of b.filing.facts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = f.id;
      btn.title = `${f.label ?? f.id}: ${f.formatted}`;
      btn.setAttribute('aria-label', `Insert the ${f.id} slot`);
      btn.addEventListener('click', () => {
        const tag = `{{fact:${f.id}}}`;
        const a = tryIn.selectionStart ?? tryIn.value.length;
        const z = tryIn.selectionEnd ?? a;
        tryIn.value = tryIn.value.slice(0, a) + tag + tryIn.value.slice(z);
        tryIn.focus();
        tryIn.setSelectionRange(a + tag.length, a + tag.length);
        tryIn.dispatchEvent(new Event('input'));
      });
      box.append(btn);
    }
  }).catch(() => {}), '0px 0px 600px 0px');
}

// ---------- chips → the stored response, at the pointer ----------
const call = $('#call');
const KIND = {
  clock: 'Docket’s own clock. Sealed by the filing hash; there is no call to read it from.',
  derived: 'Computed by the Clerk from other figures on this filing. Sealed by the hash; this page does not re-derive it.',
  count: 'A count Docket keeps itself. Sealed by the hash, not read from a call.',
  id: 'An identifier Docket assigned. Sealed by the hash, not read from a call.',
};
function excerptAt(body, pointer) {
  const parts = pointer.split('/').slice(1).map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  const key = parts.pop();
  const parent = getPointer(body, '/' + parts.map((p) => p.replace(/~/g, '~0').replace(/\//g, '~1')).join('/'));
  const lines = JSON.stringify(parent, null, 2).split('\n');
  const at = lines.findIndex((l) => l.startsWith(`  ${JSON.stringify(key)}:`) || l.trim().startsWith(`${JSON.stringify(key)}:`));
  const from = Math.max(0, at - 6), to = Math.min(lines.length, at + 7);
  const out = lines.slice(from, to).map((l, i) => (from + i === at ? `<mark>${esc(l)}</mark>` : esc(l)));
  return (from > 0 ? '  …\n' : '') + out.join('\n') + (to < lines.length ? '\n  …' : '');
}
document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', async () => {
  const open = b.getAttribute('aria-expanded') === 'true';
  document.querySelectorAll('.chip[aria-expanded=true]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
  if (open) { delete call.dataset.open; call.innerHTML = ''; return; }
  b.setAttribute('aria-expanded', 'true');
  call.dataset.open = '';
  call.innerHTML = '<p>Opening the stored response…</p>';
  try {
    const bd = await getBundle();
    const x = bd.filing.facts.find((q) => q.id === b.dataset.fact);
    if (!x) throw new Error('fact not in bundle');
    if (!x.call_id || !x.pointer || !bd.bodies[x.call_id]) {
      call.innerHTML = `<dl class="call__k"><dt>figure</dt><dd><strong>${esc(x.formatted)}</strong> — ${esc(x.label ?? x.id)}</dd><dt>kind</dt><dd>${esc(KIND[x.type] ?? x.type)}</dd></dl>`;
      return;
    }
    const body = bd.bodies[x.call_id];
    const src = x.type === 'chain' ? 'a Solana RPC response' : 'a CoinGecko API response';
    call.innerHTML = `<dl class="call__k">
      <dt>figure</dt><dd><strong>${esc(x.formatted)}</strong> — ${esc(x.label ?? x.id)}</dd>
      <dt>read from</dt><dd>${esc(src)}, stored as <a href="/c/${esc(x.call_id)}?p=${encodeURIComponent(x.pointer)}"><code>${esc(x.call_id)}</code></a></dd>
      <dt>JSON pointer</dt><dd><code>${esc(x.pointer)}</code> → <code>${esc(x.raw)}</code></dd>
      <dt>body SHA-256</dt><dd><code>${esc(body.sha256)}</code></dd>
    </dl><pre>${excerptAt(JSON.parse(body.text), x.pointer)}</pre>`;
  } catch (e) {
    call.innerHTML = `<p>Could not open the stored response here (${esc(e.message)}). The app’s own call page has it: <a href="/f/${NO}">/f/${NO}</a>.</p>`;
  }
}));

// ---------- exhibit B: re-run the record ----------
const res = $('#vresult');
const runBtn = $('#vrun');
const tBtn = $('#vtamper');
let tampered = false;
let txCache = null;
function step(id, s, detail) {
  const li = $('#s-' + id);
  li.dataset.s = s;
  const n = li.querySelector('.step__n');
  n.dataset.n ??= n.textContent;
  n.textContent = s === 'ok' ? '✓' : s === 'bad' ? '✕' : n.dataset.n;
  if (detail != null) li.querySelector('.step__d').innerHTML = detail;
}
const vstamp = $('#vstamp');
const verdict = (v, html, stamp = true) => {
  res.dataset.v = v;
  res.innerHTML = html;
  if (!vstamp) return;
  vstamp.removeAttribute('data-v');
  void vstamp.offsetWidth; // restart the stamp's press on every verdict
  if (stamp && (v === 'ok' || v === 'bad')) {
    vstamp.textContent = v === 'ok' ? 'Verified' : 'Not verified';
    vstamp.dataset.v = v;
  }
};
function tamperCopy(f) {
  const g = structuredClone(f);
  const x = g.facts.find((q) => q.id === 'volume');
  const [int, frac] = String(x.raw).split('.');
  const d = (Number(int.at(-1)) + 1) % 10;
  x.raw = int.slice(0, -1) + d + (frac != null ? '.' + frac : '');
  x.formatted = '$' + Math.round(Number(x.raw)).toLocaleString('en-US');
  return { g, from: f.facts.find((q) => q.id === 'volume').formatted, to: x.formatted };
}
async function rpcGetTx(sig) {
  if (txCache) return { ...txCache, cached: true };
  let last = null;
  for (const url of RPCS) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j.result) { txCache = { url, j }; return { url, j, cached: false }; }
      last = new Error('transaction not found');
    } catch (e) { last = e; }
  }
  throw last ?? new Error('no RPC answered');
}
let running = false;
async function verify() {
  if (running) return;
  running = true; runBtn.disabled = tBtn.disabled = true;
  ['bodies', 'ptr', 'hash', 'root', 'memo', 'chain'].forEach((s) => step(s, 'idle'));
  verdict('run', tampered ? 'Re-running on the tampered copy…' : 'Running in this browser…');
  const bad = [];
  try {
    const bd = await getBundle();
    let f = bd.filing;
    if (tampered) { const t = tamperCopy(f); f = t.g; $('#tamper-what').textContent = `the event value, ${t.from} → ${t.to}`; }

    step('bodies', 'run'); await sleep(260);
    let nb = 0, wrongB = 0;
    for (const [id, b] of Object.entries(bd.bodies)) {
      nb++;
      const got = await sha256Hex(b.text);
      if (got !== b.sha256 || f.facts.some((q) => q.call_id === id && q.body_sha256 !== got)) wrongB++;
    }
    wrongB ? (bad.push('bodies'), step('bodies', 'bad', `${wrongB} of ${nb} stored bodies differ from the hash the filing committed to`)) : step('bodies', 'ok', `${nb} of ${nb} SHA-256 hashes recomputed here, each equal to the hash its cited figures committed to`);

    step('ptr', 'run'); await sleep(260);
    let n = 0; const wrongP = [];
    for (const x of f.facts) {
      if (!x.call_id || !x.pointer || !bd.bodies[x.call_id]) continue;
      n++;
      const stored = getPointer(JSON.parse(bd.bodies[x.call_id].text), x.pointer);
      if (!sameValue(stored, x.raw)) wrongP.push(`<code>${esc(x.pointer)}</code> reads <code>${esc(JSON.stringify(stored))}</code>, the filing says <code>${esc(x.raw)}</code>`);
    }
    const derived = f.facts.filter((x) => x.type === 'derived').length;
    wrongP.length ? (bad.push('figures'), step('ptr', 'bad', `${wrongP.length} of ${n} cited figures are not in their stored response: ${wrongP.join('; ')}`)) : step('ptr', 'ok', `${n} of ${n} cited figures read back out of their stored responses${derived ? ` · ${derived} derived figure sealed, not re-derived here` : ''}`);

    step('hash', 'run'); await sleep(260);
    const mine = await filingHash(f);
    mine === bd.filing_hash ? step('hash', 'ok', `<code>${mine}</code>`) : (bad.push('filing hash'), step('hash', 'bad', `computed <code>${short(mine)}</code> ≠ filed <code>${short(bd.filing_hash)}</code>`));

    const a = bd.anchor;
    step('root', 'run'); await sleep(260);
    const root = await merkleRoot(a.leaves.map((l) => (l.seq === f.seq ? mine : l.filing_hash)));
    root === a.root_hex ? step('root', 'ok', `${a.leaves.length} leaves for hour ${esc(a.hour_utc)} UTC → <code>${short(root)}</code>`) : (bad.push('Merkle root'), step('root', 'bad', `computed <code>${short(root)}</code> ≠ sealed <code>${short(a.root_hex)}</code>`));

    step('memo', 'run'); await sleep(260);
    const memo = memoText({ ...a, root_hex: root });
    memo === memoText(a) ? step('memo', 'ok', `<code>${esc(memo)}</code>`) : (bad.push('memo'), step('memo', 'bad', `this copy would need the memo <code>${esc(memo.slice(0, 42))}…</code>, not the one that was sealed`));

    step('chain', 'run');
    try {
      const { url, j, cached } = await rpcGetTx(a.memo_sig);
      const onchain = memoFromTx(j);
      const when = j.result.blockTime ? new Date(j.result.blockTime * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '—';
      const where = `${esc(new URL(url).host)}${cached ? ' (read once, reused for this run)' : ''} · slot ${Number(j.result.slot)} · block time ${esc(when)} · <a href="https://solscan.io/tx/${esc(a.memo_sig)}" rel="noopener">Solscan</a>`;
      onchain === memo ? step('chain', 'ok', `memo in <code>${short(a.memo_sig)}</code> equals the text above, byte for byte · ${where}`)
        : (bad.push('Solana memo'), step('chain', 'bad', `Solana holds <code>${esc(String(onchain).slice(0, 42))}…</code> — not what this copy produces · ${where}`));
    } catch (e) {
      step('chain', 'idle', `No public RPC answered from this browser (${esc(e.message)}). Steps 1–5 stand on their own; <a href="https://solscan.io/tx/${esc(a.memo_sig)}" rel="noopener">Solscan</a> is a second source.`);
      bad.push(null);
    }
    const real = bad.filter(Boolean);
    if (!real.length && !bad.length) verdict('ok', `VERIFIED ${NO} — every step passed, in this browser, just now.`);
    else if (!real.length) verdict('run', `Steps 1–5 passed in this browser; the chain read did not complete.`);
    else verdict('bad', `NOT VERIFIED — ${real.length} check${real.length > 1 ? 's' : ''} failed (${real.join(', ')}). ${tampered ? 'One digit was enough: the record sealed on Solana no longer matches this copy.' : ''}`);
  } catch (e) {
    verdict('bad', `The check could not run here: ${esc(e.message)}`, false);
  } finally {
    running = false; runBtn.disabled = tBtn.disabled = false;
    runBtn.textContent = 'Run the check again';
  }
}
runBtn?.addEventListener('click', verify);
tBtn?.addEventListener('click', () => {
  tampered = !tampered;
  tBtn.textContent = tampered ? 'Undo the tamper' : 'Tamper: change one digit';
  if (!tampered) $('#tamper-what').textContent = 'the event value';
  verify();
});
whenSeen($('#verify'), verify, '0px 0px -30% 0px');

// ---------- the clip plays only while it is on screen (and never under reduced motion) ----------
const clip = $('#broll');
if (clip) {
  // the poster is a below-the-fold image: fetched only as the film nears the viewport, so it never competes with the hero
  whenSeen(clip, () => { clip.poster = clip.dataset.poster; }, '0px 0px 900px 0px');
  if (still) clip.controls = true;
  else if ('IntersectionObserver' in window) {
    new IntersectionObserver((es) => es.forEach((e) => (e.isIntersecting ? clip.play().catch(() => (clip.controls = true)) : clip.pause())), { threshold: 0.25 }).observe(clip);
  } else clip.controls = true;
}

// ---------- terminal replay of the committed CLI run ----------
const term = $('#term');
whenSeen(term, async () => {
  if (still || !term) return;
  const lines = term.innerHTML.split('\n');
  term.innerHTML = '';
  for (const l of lines) {
    term.insertAdjacentHTML('beforeend', l + '\n');
    await sleep(l.includes('PASS') ? 340 : 200);
  }
  term.insertAdjacentHTML('beforeend', '<span class="cur" aria-hidden="true"></span>');
});

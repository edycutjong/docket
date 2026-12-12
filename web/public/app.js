// Progressive enhancement only — every page is complete without this file.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// copy citation
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-copy]');
  if (!b) return;
  const text = `${b.dataset.copy} — ${location.origin}${location.pathname}`;
  try {
    await navigator.clipboard.writeText(text);
    const old = b.textContent;
    b.textContent = 'Copied';
    setTimeout(() => (b.textContent = old), 1400);
  } catch {
    window.prompt('Copy this citation', text);
  }
});

// raw-call page: recompute the body hash in the browser
const hc = $('#hashcheck');
if (hc) {
  hc.addEventListener('click', async () => {
    const out = $('#hashout');
    hc.disabled = true;
    out.textContent = 'fetching…';
    try {
      const buf = await (await fetch(hc.dataset.url, { cache: 'no-store' })).arrayBuffer();
      const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((x) => x.toString(16).padStart(2, '0')).join('');
      out.textContent = h === hc.dataset.sha ? '✓ matches' : '✕ DIFFERS: ' + h;
      out.className = h === hc.dataset.sha ? '' : 'w';
    } catch (err) {
      out.textContent = 'failed: ' + err.message;
    }
    hc.disabled = false;
  });
}

// ledger: a nudge when the worker files something while the page is open (polls the public head endpoint; no auto-reload)
const rows = $('#rows');
if (rows) {
  const head = Number(rows.dataset.head || 0);
  const poll = async () => {
    try {
      const j = await (await fetch('/api/v1/head', { cache: 'no-store' })).json();
      if (j.head_seq > head) {
        let bar = $('#newbar');
        if (!bar) {
          bar = document.createElement('p');
          bar.id = 'newbar';
          bar.className = 'banner';
          bar.setAttribute('role', 'status');
          rows.parentElement.insertBefore(bar, rows);
        }
        const n = j.head_seq - head;
        bar.innerHTML = `${n} new filing${n === 1 ? '' : 's'} since this page loaded — latest <a href="/f/${esc(j.last_filing.no)}">${esc(j.last_filing.no)}</a>. <a href="/">Reload the register</a>`;
      }
    } catch (err) {
      const t = document.getElementById('newbar');
      if (!t) { const rows = document.getElementById('rows'); if (rows) { const b = document.createElement('p'); b.id = 'newbar'; b.className = 'banner banner--degraded'; b.setAttribute('role', 'status'); rows.parentElement.insertBefore(b, rows); } }
      const bar = document.getElementById('newbar');
      if (bar && !bar.querySelector('a')) bar.textContent = 'Live updates paused: could not reach /api/v1/head (' + (err && err.message ? err.message : 'network') + '). This register is a snapshot; reload to refresh.';
    }
  };
  setInterval(poll, 20000);
}

// paste-a-mint admission — a POST on an explicit click, never a GET
const form = $('#admit-form');
if (form) {
  const out = $('#admit-out');
  const input = $('#mint');
  const btn = form.querySelector('button');
  const show = (html) => (out.innerHTML = html);
  const attr = '<p class="muted fine">Data by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko API</a>.</p>';
  const figs = (list) => `<ul class="plainlist">${list.map((f) => `<li>${esc(f.label)}: ${f.call_id ? `<a class="chip" href="/c/${esc(f.call_id)}?p=${encodeURIComponent(f.pointer)}#hit"><span class="chip__v">${esc(f.formatted)}</span><span class="chip__id">c_…${esc(f.call_id.slice(-4))}</span></a>` : esc(f.formatted)}</li>`).join('')}</ul>`;
  async function waitForFiling(mint) {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      const j = await (await fetch(`/api/v1/token/${mint}`, { cache: 'no-store' })).json();
      const open = j.filings?.find((f) => f.form === 'OPEN-0');
      if (open) return open;
    }
    return null;
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mint = input.value.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return show('<p class="w">That is not a Solana mint address — base58, 32–44 characters.</p>');
    btn.disabled = true;
    show('<p class="muted">Checking CoinGecko for this token’s pools…</p>');
    try {
      const res = await fetch('/api/v1/admit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint }) });
      const j = await res.json();
      if (j.status === 'already_on_record') return show(`<div class="admit__card"><h3>Already on the record</h3><p>This token has a docket sheet: <a href="/t/${esc(mint)}">open it</a>.</p></div>`);
      if (j.status === 'admitted') {
        show(`<div class="admit__card"><h3>Admitted — the clerk is drafting its opening statement</h3><p>Pool <code>${esc(j.pool)}</code> on ${esc(j.dex ?? 'its DEX')} is now in the watch loop. The numbered opening statement files within a minute or two, with a 24-hour look-back of liquidity events. This page checks every few seconds.</p>${figs(j.figures ?? [])}${attr}</div>`);
        const open = await waitForFiling(mint);
        if (open) location.href = `/f/${open.no}`;
        else show(out.innerHTML + '<p class="muted">Still queued — <a href="/t/' + esc(mint) + '">check its docket sheet</a> in a minute.</p>');
        return;
      }
      if (j.status === 'preview') {
        return show(`<div class="admit__card admit__card--preview"><span class="preview-tag">PREVIEW — not on the record</span><h3>${esc(j.title ?? 'Preview')}</h3><p>${esc(j.reason_text)}</p>${figs(j.figures ?? [])}<p class="muted fine">A preview is read live from CoinGecko, is not numbered, not anchored and not inserted in the ledger.</p>${attr}</div>`);
      }
      show(`<p class="w">${esc(j.message ?? j.error ?? 'Something went wrong; nothing was admitted.')}</p>`);
    } catch (err) {
      show(`<p class="w">The request failed: ${esc(err.message)}. Nothing was admitted.</p>`);
    } finally {
      btn.disabled = false;
    }
  });
}

// raw-call page: centre the cited value inside the scrolling body
// The browser's own #hit jump scrolls every scroller so the mark sits at its top edge: the top line of the <pre>, under the
// sticky header — the cited value was hidden right after a chip click. Centre it in the <pre> and in the window after load.
const hit = $('#hit');
if (hit) {
  const centre = () => hit.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (document.readyState === 'complete') requestAnimationFrame(centre);
  else addEventListener('load', () => requestAnimationFrame(centre), { once: true });
}

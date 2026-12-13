// /my (the holder's docket) and /r/<id> (the view receipt). Server-rendered from the STORED wallet view; the page never spends a
// CoinGecko call on a GET. Looking a wallet up is an explicit POST (the Connect / Look up button), handled by the worker.
import { walletSummary } from '../lib/walletsummary.js';
import { format } from '../worker/format.js';
import { countStatsRo, latestWalletView, listFilings, receiptView, walletMints, type StoredHolding, type StoredWalletView } from './data.js';
import { esc, hhmmss, layout, notFound, shortId, shortMint, solscanAcct, utc } from './html.js';
import { row, type Ctx } from './pages.js';

const STATUS_WORDS: Record<string, string> = {
  on_record: 'on the record',
  admitted_now: 'admitted now',
  preview: 'not on the record',
  not_indexed: 'no indexed pool',
  out_of_band: 'not watched',
  native: 'native SOL',
  no_value: 'unpriced',
  slots_full: 'watch list full',
  limit: 'not admitted (3 per connect)',
  error: 'not admitted',
  filed_once: 'filed once, not watched',
};

const usd = (v: string | null) => (v == null ? '—' : format('usd', v));

function holdingRow(c: Ctx, v: StoredWalletView, h: StoredHolding): string {
  const watched = h.status === 'on_record' || h.status === 'admitted_now' || h.status === 'filed_once';
  const n = watched ? (c.db.prepare(`SELECT COUNT(*) n FROM filings WHERE mint=?`).get(h.mint) as { n: number }).n : 0;
  const rc = h.receipt ? receiptView(c.db, h.receipt) : null;
  const name = esc(h.symbol ?? h.name ?? shortMint(h.mint));
  const token = watched ? `<a href="/t/${esc(h.mint)}">${name}</a>` : name;
  const line = rc
    ? `<p class="viewline"><span class="tag">computed now, not filed</span> Your wallet value (CoinGecko, ${esc(hhmmss(rc.wallet_call?.fetched_at))}) = <strong>${esc(rc.held_fmt)}</strong> = <strong>${esc(rc.ratio_fmt)}</strong> of this pool’s reported reserve (<strong>${esc(rc.reserve_fmt)}</strong>, ${esc(hhmmss(rc.pool_call?.fetched_at))}). A measurement, not exit capacity or advice. <a href="/r/${esc(rc.id)}">receipt</a></p>`
    : '';
  return `<li class="hold hold--${esc(h.status)}">
  <span class="hold__tok">${token}${h.symbol || h.name ? `<br><span class="muted"><code>${esc(shortMint(h.mint))}</code></span>` : ''}</span>
  <span class="hold__val">${esc(usd(h.value_usd))}</span>
  <span class="hold__st"><span class="tag">${esc(STATUS_WORDS[h.status] ?? h.status)}</span>${watched ? ` · ${n} filing${n === 1 ? '' : 's'}${h.status === 'admitted_now' && n === 0 ? ' (opening statement due within a minute)' : ''}` : ''}</span>
  ${h.note ? `<span class="hold__note muted">${esc(h.note)}</span>` : ''}
  ${line}
</li>`;
}

export function myPage(c: Ctx, wallet: string | null): string {
  const stats = countStatsRo(c.db);
  let v = wallet ? latestWalletView(c.db, wallet) : null;
  const intro = `<p class="lede">Connect a wallet or paste a public address. The clerk reads what the address holds <span class="tag">as indexed by CoinGecko</span>, puts the in-band tokens on the record, and shows only the filings about them — each with the raw call behind every figure. <strong>No signature is requested</strong>; balances are public.</p>`;
  const connect = `<section class="connect" aria-labelledby="c-h">
    <h2 id="c-h" class="sect sect--tight">Look up a wallet</h2>
    <div id="wallets" class="wallets" aria-live="polite"><span class="muted">Looking for wallets in this browser…</span></div>
    <form id="my-form" class="admit__form" action="/my" method="get" novalidate>
      <label class="sr" for="my-addr">Solana wallet address</label>
      <input id="my-addr" name="wallet" class="input" inputmode="text" autocomplete="off" spellcheck="false" placeholder="Paste a public wallet address" value="${esc(wallet ?? '')}">
      <button class="btn" type="submit" id="my-go">Look up</button>
    </form>
    <p class="hint muted">Looking up spends one CoinGecko call and may admit up to three of the wallet’s tokens, so it is a click (a POST), never a page view. Opening this page or a feed never does.</p>
    <div id="my-out" class="admit__out" role="status" aria-live="polite"></div>
  </section>`;
  if (!wallet || !v) {
    const note = wallet
      ? `<p class="empty" id="my-none">No stored view for <code>${esc(shortMint(wallet))}</code> yet. Use <em>Look up</em> above (it needs JavaScript, because it is a POST). The address is public; nothing is signed.</p>`
      : '';
    const body = `<article class="sheet sheet--my" aria-labelledby="my-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · my docket</nav>
  <p class="eyebrow">My docket · read-only</p>
  <h1 id="my-h" class="title">The filings about what you hold</h1>
  ${intro}${connect}${note}
  <p class="muted tally">Outside wallets that signed “count me”: <strong>${stats.counted}</strong>. ${stats.counted === 0 ? 'None so far.' : ''} A signature is a free message, never a transaction; the team’s own test wallets are counted too unless the traction log says otherwise.</p>
</article>`;
    return layout({ title: 'My docket · Docket', path: '/my', description: 'Connect or paste a Solana wallet: the filings about the tokens you hold, each figure tied to its stored CoinGecko call.', body, scripts: ['/static/my.js'], ...(wallet ? { head: `<meta name="robots" content="noindex">` } : {}) }); // the bare entry page holds nothing personal; a looked-up address stays out of search
  }

  // a stored view keeps what was true at lookup time; the headline and the on-the-record status are re-derived here from the current registry
  // seed-universe pools have no `tokens` row (always watched); a user-admitted token is untracked only when its row says tracked=0
  const tracked = (m: string) => (c.db.prepare(`SELECT tracked FROM tokens WHERE mint=?`).get(m) as { tracked: number } | undefined)?.tracked !== 0;
  v = { ...v, holdings: v.holdings.map((h) => ((h.status === 'on_record' || h.status === 'admitted_now') && !tracked(h.mint) ? { ...h, status: 'filed_once', note: 'The clerk filed an opening statement for this token and is not watching it now (its pool sits outside the reserve band). The filing stays: the ledger is append-only.' } : h)) };
  const sm = walletSummary(v.holdings.map((h) => h.status));
  v = { ...v, n_tokens: sm.n, counts: sm.counts, summary: sm.text };
  const mints = walletMints(v);
  const filings = listFilings(c.db, { mints, limit: 60 });
  const wl = v.holdings.filter((h) => h.status !== 'native');
  const listed = [...wl].sort((a, b) => Number(b.value_usd ?? -1) - Number(a.value_usd ?? -1));
  const body = `<article class="sheet sheet--my" aria-labelledby="my-h" data-wallet="${esc(v.wallet)}">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · <a href="/my">my docket</a></nav>
  <p class="eyebrow">My docket · read-only · <a href="${esc(solscanAcct(v.wallet))}" rel="noopener">${esc(shortMint(v.wallet))}</a></p>
  <h1 id="my-h" class="title">${esc(v.summary.charAt(0).toUpperCase() + v.summary.slice(1))}.</h1>
  <dl class="stats stats--sheet" aria-label="This view">
    <div><dt>wallet value</dt><dd>${esc(usd(v.total_value_usd))} <span class="tag">CoinGecko</span></dd></div>
    <div><dt>balances as indexed</dt><dd>${esc(utc(v.indexed_at))}</dd></div>
    <div><dt>looked up</dt><dd>${esc(utc(v.at))} · <a href="/c/${esc(v.call_id)}"><code>${esc(shortId(v.call_id))}</code></a></dd></div>
    <div><dt>filings about these tokens</dt><dd>${filings.length}</dd></div>
  </dl>
  ${connect}
  <section class="blk" aria-labelledby="h-h"><h2 id="h-h" class="sect">What you hold</h2>
    <ul class="holds">${listed.length ? listed.map((h) => holdingRow(c, v, h)).join('\n') : '<li class="empty">This address holds no SPL tokens CoinGecko indexes.</li>'}</ul>
    <p class="muted">Native SOL is never admitted. Tokens CoinGecko cannot price have no pool to watch. A token outside the reserve band the clerk watches (${c.band ? `${esc(format('usd', String(c.band.min)))}–${esc(format('usd', String(c.band.max)))} of pool reserve` : 'a fixed reserve band'}) stays off the record — majors and stablecoins never pad it.</p>
  </section>
  <section class="blk" aria-labelledby="d-h"><h2 id="d-h" class="sect">Your docket, newest first</h2>
    ${filings.length ? `<ol class="rows">${filings.map((r) => row(c.db, r)).join('\n')}</ol>` : '<p class="empty">Nothing is filed about these tokens yet. Each admitted or watched token gets a numbered opening statement, then a filing whenever a liquidity event at or above the floor happens.</p>'}
  </section>
  <section class="blk" aria-labelledby="f-h"><h2 id="f-h" class="sect">Follow it in a feed reader</h2>
    <p><a class="btn" href="/feed/w/${esc(v.wallet)}.atom">Atom</a> <a class="btn" href="/feed/w/${esc(v.wallet)}.json">JSON feed</a> <button class="btn" type="button" id="my-refresh" data-wallet="${esc(v.wallet)}">Look up again</button></p>
    <p class="muted">Pull, never push: the feed lists filings about the tokens this view put on the record. Reading it costs no CoinGecko call.</p>
  </section>
  <section class="blk" id="countme" hidden aria-labelledby="cm-h"><h2 id="cm-h" class="sect">Count me</h2>
    <p>Sign a free message with this wallet so it is counted as an outside user. It is a message, not a transaction: no fee, no funds move. Outside wallets counted so far: <strong>${stats.counted}</strong>.</p>
    <p><button class="btn" type="button" id="count-me">Sign “count me”</button></p><div id="count-out" role="status" aria-live="polite"></div>
  </section>
</article>`;
  return layout({
    title: `${shortMint(v.wallet)} — my docket · Docket`, path: '/my', description: `${v.summary}. Filings about the tokens this wallet holds, each figure tied to its stored CoinGecko call.`, body, scripts: ['/static/my.js'],
    head: `<meta name="robots" content="noindex">\n<link rel="alternate" type="application/atom+xml" title="Docket — this wallet’s filings" href="/feed/w/${esc(v.wallet)}.atom">`,
  });
}

export function receiptPage(c: Ctx, id: string): string | null {
  const r = receiptView(c.db, id);
  if (!r) return null;
  const call = (m: typeof r.wallet_call, ptr: string, label: string) =>
    m ? `<tr><th scope="row">${esc(label)}</th><td><a href="/c/${esc(m.id)}?p=${encodeURIComponent(ptr)}"><code>${esc(shortId(m.id))}</code></a></td><td><code>${esc(m.path.replace('/onchain/', '…/'))}</code></td><td>${esc(utc(m.fetched_at))}</td><td><code>${esc(ptr)}</code></td></tr>` : '';
  const rc = r.recomputed;
  const body = `<article class="sheet" aria-labelledby="r-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · <a href="/my?wallet=${esc(r.wallet)}">my docket</a> · receipt</nav>
  <p class="eyebrow">View receipt · computed when the wallet was looked up · <strong>not part of any filing</strong></p>
  <h1 id="r-h" class="title">${esc(r.held_fmt)} is ${esc(r.ratio_fmt)} of the pool’s reported reserve</h1>
  <p class="lede">${esc(r.symbol ?? shortMint(r.mint))}: the wallet <a href="${esc(solscanAcct(r.wallet))}" rel="noopener">${esc(shortMint(r.wallet))}</a> held ${esc(r.held_fmt)} of it (CoinGecko, as indexed), and the top pool’s reserve read ${esc(r.reserve_fmt)}. That ratio is a measurement. It is not exit capacity, sale proceeds or slippage, and no pool mechanics were simulated.</p>
  <table class="recipe"><thead><tr><th></th><th>stored call</th><th>endpoint</th><th>fetched</th><th>pointer</th></tr></thead><tbody>
    ${call(r.wallet_call, r.wallet_pointer, 'wallet value')}${call(r.pool_call, r.pool_pointer, 'pool reserve')}
  </tbody></table>
  <p><strong>Formula</strong> <code>${esc(r.formula)}</code></p>
  <p id="rc-server" class="verdict ${rc?.ok ? 'verdict--ok' : 'verdict--bad'}">${rc ? (rc.ok ? 'This server re-read both stored bodies just now and got the same two figures and the same ratio.' : 'This server re-read the stored bodies and the figures DIFFER from the receipt — treat the receipt as unverified.') : 'The stored bodies could not be re-read.'}</p>
  <p><button class="btn" type="button" id="rc-go" data-held-url="/api/v1/calls/${esc(r.wallet_call?.id ?? '')}/raw" data-held-ptr="${esc(r.wallet_pointer)}" data-pool-url="/api/v1/calls/${esc(r.pool_call?.id ?? '')}/raw" data-pool-ptr="${esc(r.pool_pointer)}" data-ratio="${esc(r.ratio)}">Recompute in this browser</button></p>
  <div id="rc-out" role="status" aria-live="polite"></div>
</article>`;
  return layout({ title: `Receipt ${r.id} · Docket`, path: `/r/${r.id}`, description: `${r.held_fmt} is ${r.ratio_fmt} of the pool's reported reserve — a view-time measurement with its two stored calls.`, body, scripts: ['/static/receipt.js'], head: `<meta name="robots" content="noindex">` });
}

export { notFound };

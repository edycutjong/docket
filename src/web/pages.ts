// Page builders. Each returns a full HTML document. Server-rendered: a judge sees the record with JavaScript off;
// scripts only add the in-browser verification, the admission form and the live "new filing" nudge.
import type { DB } from '../lib/db.js';
import type { Fact } from '../worker/facts.js';
import {
  anchorState, chainLevel, chipCount, citedBy, featuredFiling, filingView, integrationsView, investigatorNote, isEventForm, ledgerStats, listFilings, rawCall,
  REASON_TEXT, nextSealIso, tokenSheet, withheldCounts, withheldList, type FilingRow, type FilingView, type LedgerStats,
} from './data.js';
import { ago, blockHtml, chipHtml, esc, factRank, factTip, hhmmss, layout, notFound, shortId, shortMint, solscanAcct, solscanTx, stamp, utc } from './html.js';
import { renderJson } from './jsonview.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Ctx {
  db: DB;
  forms: Json;
  coreUniverse: number;
  audit: { unbound: number; filings: number; problems: number } | null;
  anchorWallet: string | null;
  now: () => Date;
  /** the reserve band (USD) the clerk watches, from config/universe.json */
  band?: { min: number; max: number };
}

const fmtInt = (n: number) => n.toLocaleString('en-US');
const hours = (h: number | null) => (h === null ? '—' : h < 10 ? h.toFixed(1) : String(Math.round(h)));
/** unattended age: minutes under 2 h (0.8 h reads as a demo that just started), hours after */
const unattended = (h: number | null) => (h === null ? '—' : h < 2 ? `${Math.max(1, Math.round(h * 60))} min` : `${hours(h)} h`);

// ---------- shared pieces ----------
function badge(a: ReturnType<typeof anchorState>): string {
  return `<span class="badge badge--${a.state}">${esc(a.label)}</span>`;
}

/** A filing's headline, as chips, without loading call metadata (rows on lists). */
function lightHeadline(row: FilingRow, db: DB): string {
  const r = db.prepare(`SELECT facts_json, template_json FROM filings WHERE no=?`).get(row.no) as { facts_json: string; template_json: string };
  const facts = JSON.parse(r.facts_json) as Fact[];
  const t = JSON.parse(r.template_json) as { template: { headline: string } };
  // headline text = first paragraph of the stored, re-rendered text; spans are re-derived from the template
  const byId = new Map(facts.map((f) => [f.id, f]));
  const tpl = t.template.headline;
  let out = '';
  let last = 0;
  for (const m of tpl.matchAll(/\{\{fact:([A-Za-z][A-Za-z0-9_]*)\}\}/g)) {
    out += esc(tpl.slice(last, m.index));
    const f = byId.get(m[1]!)!;
    out += chipHtml(f, { calls: new Map(), byId, figBase: `/f/${row.no}` } as unknown as FilingView);
    last = m.index! + m[0].length;
  }
  return out + esc(tpl.slice(last));
}

export function row(db: DB, r: FilingRow, o: { showToken?: boolean } = {}): string {
  const a = anchorState(db, r);
  const chips = chipCount(db, r.no);
  const lvl = r.form === 'LIQ-1' ? `<span class="lvl" title="${esc(chainLevel(r.chain_check).text)}">${esc(chainLevel(r.chain_check).tag)}</span>` : '';
  void o;
  return `<li class="row row--${esc(r.form.toLowerCase())}">
  <a class="row__no" href="/f/${esc(r.no)}">${esc(r.no)}</a>
  <span class="row__form">${esc(r.form)}</span>
  <span class="row__head">${lightHeadline(r, db)}</span>
  <span class="row__meta"><time datetime="${esc(r.filed_at)}" title="filed ${esc(utc(r.filed_at))}">${esc(hhmmss(r.filed_at))}</time> <span class="tag">ledger</span> · ${chips} figure${chips === 1 ? '' : 's'} ${lvl}</span>
  ${badge(a)}
</li>`;
}

/** the worker's raw status reason, in words a visitor can act on */
function degradedWords(raw: string): string {
  const r = raw.replace(/^(degraded|paused):\s*/, '');
  let m = /^pools\/multi (\d+)/.exec(r);
  if (m) return `CoinGecko's pool-snapshot call is failing (HTTP ${m[1]})`;
  m = /^liquidity_events (\d+)/.exec(r);
  if (m) return `CoinGecko's liquidity-events call is failing (HTTP ${m[1]})`;
  if (/heartbeat/.test(r)) return r.charAt(0).toUpperCase() + r.slice(1);
  return r || 'the worker reports a problem';
}

function degradedBanner(s: LedgerStats): string {
  if (!s.degraded.is) return '';
  return `<div class="banner banner--degraded banner--slim" role="status"><strong>DEGRADED</strong> · ${esc(degradedWords(s.degraded.reason))} · last good filing ${s.last_filing ? `<a href="/f/${esc(s.last_filing.no)}">${esc(s.last_filing.no)}</a>, ${esc(utc(s.last_filing.filed_at))}` : 'none yet'} · the ledger never back-dates: it files late (<code>late_by_s</code>) or not at all.</div>`;
}

// ---------- / ----------
export function ledgerPage(c: Ctx, q: URLSearchParams): string {
  const now = c.now();
  const s = ledgerStats(c.db, { audit: c.audit, coreUniverse: c.coreUniverse, now });
  const all = q.get('all') === '1';
  const rows = listFilings(c.db, { forms: all ? undefined : ['LIQ-1', 'HOLD-1'], limit: 60 });
  const feat = featuredFiling(c.db);
  const lastAnchor = c.db.prepare(`SELECT memo_sig FROM anchors WHERE status='confirmed' AND memo_sig IS NOT NULL ORDER BY id DESC LIMIT 1`).get() as { memo_sig: string } | undefined;
  const floor: number = c.forms['LIQ-1'].liq_event_usd;
  const p50 = s.live_latency.p50;

  const hero = `<section class="hero" aria-labelledby="h1">
  <div class="hero__grid">
    <div class="hero__main">
      <p class="eyebrow">The record · ran unattended <strong>${esc(unattended(s.running_hours))}</strong> since the ${esc(s.running_basis)}${s.first_anchor_at ? ` (<a href="${esc(c.anchorWallet ? solscanAcct(c.anchorWallet) : '/integrations/verify')}" rel="noopener">${esc(utc(s.first_anchor_at))}</a>)` : ''}</p>
      <h1 id="h1" class="hero__title">Every cited figure filed with its call. <em>Anchored on Solana.</em></h1>
      <p class="lede">A clerk watches <span class="tag">${esc(String(s.universe.core + s.universe.admitted))} pools</span> and files a numbered report when long-tail liquidity moves; every figure links to the stored CoinGecko call it came from.</p>
    </div>
    <section class="admit" aria-labelledby="admit-h">
      <h2 id="admit-h" class="sect sect--tight">Is your token on the record?</h2>
      <form id="admit-form" class="admit__form" action="/api/v1/admit" method="post" novalidate>
        <label class="sr-only" for="mint">Solana token mint address</label>
        <input id="mint" name="mint" class="input" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste a Solana token mint" pattern="[1-9A-HJ-NP-Za-km-z]{32,44}" required>
        <button class="btn btn--ink" type="submit">Put it on the record</button>
      </form>
      <p class="hint">Only an explicit click admits a token. Long-tail pools get a numbered opening statement; others get a labelled preview, <em>not</em> on the record.</p>
      <div id="admit-out" class="admit__out" role="status" aria-live="polite"></div>
    </section>
  </div>
  <ul class="figs" aria-label="Headline figures">
    <li class="fig"><a href="#register"><span class="fig__v">${fmtInt(s.event_filings)}</span><span class="fig__l">event filings</span></a><span class="fig__s">liquidity events ≥ $${fmtInt(floor)} · ${fmtInt(s.opening_statements)} opening statements shown apart</span></li>
    <li class="fig"><a href="/api/v1/ledger"><span class="fig__v">${p50 === null ? '—' : `${p50} s`}</span><span class="fig__l">p50 block time → filing${s.live_latency.n ? ` · n=${s.live_latency.n}` : ''}</span></a><span class="fig__s">${s.live_latency.n ? `filed live, max ${s.live_latency.max} s` : 'no live event filed yet — never estimated'}${s.late_event_filings ? ` · ${s.late_event_filings} late, counted apart` : ''}${s.all_latency.n ? ` · all ${s.all_latency.n} event filings: p50 ${s.all_latency.p50} s, p95 ${s.all_latency.p95} s` : ''}</span></li>
    <li class="fig"><a href="${lastAnchor ? esc(solscanTx(lastAnchor.memo_sig)) : '/integrations/verify'}" rel="noopener"><span class="fig__v">${fmtInt(s.anchors_confirmed)}</span><span class="fig__l">hourly anchors on mainnet</span></a><span class="fig__s">${fmtInt(s.filings_anchored)} of ${fmtInt(s.filings)} filings sealed in a Merkle root</span></li>
  </ul>
</section>`;

  const more = `<details class="more"><summary>All the ledger’s own numbers</summary>
  <dl class="stats">
    <div><dt>filings, all forms</dt><dd><a href="/?all=1#register">${fmtInt(s.filings)}</a> <span class="tag">ledger</span></dd></div>
    <div><dt>withheld by the gate (organic)</dt><dd><a href="/withheld">${fmtInt(s.withheld_organic)}</a></dd></div>
    <div><dt>withheld drills (separate)</dt><dd><a href="/withheld#drill">${fmtInt(s.withheld_drill)}</a></dd></div>
    <div><dt>template-mode filings</dt><dd>${fmtInt(s.template_filings)}${s.template_rate === null ? '' : ` (${(s.template_rate * 100).toFixed(1)}%)`}</dd></div>
    <div><dt>numerals unbound</dt><dd>${s.numerals_unbound === null ? '—' : `<a href="/api/v1/ledger">${s.numerals_unbound}</a> of ${fmtInt(s.audited_filings ?? 0)} audited`}${s.audit_problems ? ` · <strong class="w">${s.audit_problems} audit problems</strong>` : ''}</dd></div>
    <div><dt>last filing</dt><dd>${s.last_filing ? `<a href="/f/${esc(s.last_filing.no)}">${esc(s.last_filing.no)}</a> · ${esc(ago(s.last_filing.filed_at, now.getTime()))}` : '—'}</dd></div>
    <div><dt>worker heartbeat</dt><dd>${s.heartbeat.age_s === null ? '—' : `${s.heartbeat.age_s} s ago · ${esc(s.heartbeat.state)}`}</dd></div>
    <div><dt>universe</dt><dd>${s.universe.core} core pools (megafilter, picked once) + ${s.universe.admitted} admitted</dd></div>
  </dl></details>`;

  const featured = feat ? featuredCard(c, feat) : `<section class="featured featured--empty" aria-label="Latest event filing">
  <p class="eyebrow">Latest event filing</p>
  <p class="empty">No liquidity event ≥ $${fmtInt(floor)} has been filed yet. The clerk is watching ${s.universe.core + s.universe.admitted} pools every 60 s${s.last_filing ? '' : ''}; the first one it sees is stamped here within minutes, with its raw calls.</p></section>`;

  const reg = `<section id="register" class="register" aria-labelledby="reg-h">
  <div class="register__head"><h2 id="reg-h" class="sect">The register</h2>
  <p class="toggle">${all ? '<a href="/#register">Event filings only</a><span aria-current="true">+ opening statements</span>' : '<span aria-current="true">Event filings only</span><a href="/?all=1#register">+ opening statements</a>'}</p></div>
  ${rows.length ? `<ol class="rows" id="rows" data-head="${s.head_seq}">${rows.map((r) => row(c.db, r)).join('\n')}</ol>` : `<p class="empty" role="status">${all ? 'The register is empty: the clerk has not filed anything yet.' : 'No event-level filing yet. The clerk files one when a pool moves ≥ $' + fmtInt(floor) + '; opening statements are behind the toggle.'}</p>`}
</section>`;

  return layout({
    title: 'Docket — filed minutes after it happens, anchored on Solana',
    path: '/',
    description: 'An autonomous clerk files numbered, cited reports about long-tail Solana liquidity — every figure bound to its stored CoinGecko call, each hour anchored to Solana mainnet.',
    body: `${degradedBanner(s)}${hero}${featured}${more}${reg}`,
    scripts: ['/static/app.js'],
  });
}

function featuredCard(c: Ctx, r: FilingRow): string {
  const v = filingView(c.db, r.no)!;
  (v as unknown as { figBase: string }).figBase = `/f/${r.no}`;
  const head = v.blocks.find((b) => b.kind === 'headline')!;
  const ctxB = v.blocks.find((b) => b.kind === 'context');
  return `<section class="featured" aria-labelledby="feat-h">
  <p class="eyebrow">Latest event filing · at the highest chain-check level reached: <strong>${esc(v.chain.tag)}</strong></p>
  <div class="featured__grid">
    <div>
      <p class="no"><a href="/f/${esc(r.no)}">${esc(r.no)}</a> <span class="row__form">${esc(r.form)}</span></p>
      <h2 id="feat-h" class="headline">${blockHtml(head, v)}</h2>
      ${ctxB ? `<p class="prose">${blockHtml(ctxB, v)}</p>` : ''}
      <p class="facts-line">${v.latency_s !== null ? `Block time → filing <strong>${v.latency_s} s</strong> <span class="tag">ledger</span> · ` : ''}${badge(v.anchor)} · <a href="/f/${esc(r.no)}">open the filing</a> · <a href="/verify/${esc(r.no)}">verify it in your browser</a></p>
    </div>
    ${stamp({ no: r.no, at: r.filed_at, animate: true })}
  </div>
</section>`;
}

// ---------- /f/<no> ----------
export function filingPage(c: Ctx, no: string): string | null {
  const v = filingView(c.db, no);
  if (!v) return null;
  const r = v.row;
  const inv = investigatorNote(c.db, r);
  const headline = v.blocks.find((b) => b.kind === 'headline')!;
  const plainHead = headline.text;
  const rest = v.blocks.filter((b) => b.kind !== 'headline');
  const sorted = [...v.facts].sort((a, b) => factRank(a) - factRank(b) || a.id.localeCompare(b.id));
  const quant = sorted.filter((f) => ['cg', 'derived', 'chain', 'token'].includes(f.type));
  const chrome = sorted.filter((f) => !['cg', 'derived', 'chain', 'token'].includes(f.type));
  const a = v.anchor;

  const resB = v.facts.find((f) => f.id === 'reserve_before');
  const resA = v.facts.find((f) => f.id === 'reserve_after');
  const readingNote = r.form === 'LIQ-1' && /removed/i.test(plainHead) && resB && resA && Number(resA.raw) >= Number(resB.raw) && !/not tied to this one event/.test(v.row.text_rendered ?? '')
    ? `<aside class="note" aria-label="Reading note"><strong>Reading note</strong> <span class="tag">added by this page, not part of the filed text</span><br>The reserve CoinGecko reported after the block time is not lower than the one before it. Its pool snapshots are periodic readings, not an exact before-and-after of this one event, so the two reserve figures describe the pool, not the effect of this removal. Both are cited exactly as returned; open their chips to see the stored calls.</aside>`
    : '';
  const level = r.form === 'LIQ-1' ? ladder(v) : `<p class="muted">${esc(v.chain.text)}</p>`;
  const anchorLine = a.anchor && a.state === 'anchored'
    ? `<p>Hour <code>${esc(a.anchor.hour_utc)}</code> · ${a.anchor.n_filings} filings (#${a.anchor.first_seq}–#${a.anchor.last_seq}) · Merkle root <code title="${esc(a.anchor.root_hex)}">${esc(a.anchor.root_hex.slice(0, 16))}…</code> · memo <a href="${esc(solscanTx(a.anchor.memo_sig!))}" rel="noopener"><code>${esc(a.anchor.memo_sig!.slice(0, 12))}…${esc(a.anchor.memo_sig!.slice(-6))}</code></a> at slot ${a.anchor.slot ?? '—'}${a.anchor.block_time ? `, ${esc(utc(a.anchor.block_time))}` : ''}</p>`
    : `<p>${esc(a.label)}. Anchors post at the next hour boundary, never on demand — until then the filing is already hash-committed and appears under the root of its hour. <span class="before">anchor: pending</span></p>`;

  const figs = (list: Fact[]) =>
    list
      .map((f) => {
        const src = f.call_id
          ? `<a href="/c/${esc(f.call_id)}${f.pointer ? `?p=${encodeURIComponent(f.pointer)}` : ''}#hit"><code>${esc(shortId(f.call_id))}</code></a> <code class="ptr">${esc(f.pointer ?? '')}</code><br><span class="muted">${esc(factTip(f, v).split(' · ').slice(0, 2).join(' · '))}</span>`
          : f.type === 'derived'
            ? `<span class="muted">derived by the Clerk: <code>${esc(f.expr ?? '')}</code>(${(f.inputs ?? []).map((i) => `<a href="#fig-${esc(i)}">${esc(i)}</a>`).join(', ')}) — recomputed by the ledger audit (<code>scripts/audit_numerals.ts</code>); on <a href="/verify/${esc(no)}">/verify</a> it is sealed by the filing hash, not re-derived</span>`
            : `<span class="muted">${esc(factTip(f, v))}</span>`;
        return `<tr id="fig-${esc(f.id)}"><th scope="row">${esc(f.label ?? f.id)}</th><td class="num">${chipHtml(f, v)}</td><td class="src">${src}</td></tr>`;
      })
      .join('\n');

  const body = `<article class="sheet" aria-labelledby="no-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · <a href="/t/${esc(r.mint)}">${esc(v.byId.get('token')?.formatted ?? shortMint(r.mint))} docket</a> · ${esc(r.form)}</nav>
  <header class="sheet__head">
    <div>
      <p class="eyebrow">Form ${esc(r.form)} · ${isEventForm(r.form) ? 'event filing' : 'opening statement'}${v.row.late_by_s ? ` · <strong class="w">filed ${r.late_by_s} s past the 5-minute mark</strong>` : ''}</p>
      <h1 id="no-h" class="no no--big">${esc(no)}</h1>
    </div>
    ${stamp({ no, at: r.filed_at, animate: true })}
  </header>
  <h2 class="headline">${blockHtml(headline, v)}</h2>
  ${rest.map((b) => `<p class="prose prose--${b.kind}">${blockHtml(b, v)}</p>`).join('\n')}
  ${readingNote}
  <p class="actions"><a class="btn btn--ink" href="/verify/${esc(no)}">Verify this filing in your browser</a> <a class="btn" href="/api/v1/filings/${esc(no)}">JSON</a> <button class="btn" type="button" data-copy="${esc(`${no} — ${plainHead}`)}">Copy citation</button></p>
  <p class="hint">Click any <a class="chip chip--demo" href="#figures"><span class="chip__v">blue figure</span><span class="chip__id">call</span></a> to open the stored response it was read from (CoinGecko, or a public Solana RPC for chain facts), with that exact value marked. A figure tagged <i>derived</i> jumps to its formula below.</p>

  <section class="blk" aria-labelledby="chain-h"><h3 id="chain-h" class="sect">Chain check</h3>${level}</section>
  ${inv ? `<section class="blk" aria-labelledby="inv-h"><h3 id="inv-h" class="sect">Investigator note</h3>
    <p>The Investigator (<code>${esc(inv.model)}</code>) checked <strong>${inv.calls.length}</strong> follow-up call${inv.calls.length === 1 ? '' : 's'} before the Clerk classified this event as <strong>${esc(String(v.claim?.label ?? 'unknown').replace(/_/g, ' '))}</strong>. The classification is a closed set the Clerk verifies against the stored calls itself; no free model text is shown here.</p>
    <ul class="calls">${inv.calls.map((x) => `<li><code>${esc(x.tool)}</code> → <a href="/c/${esc(x.call_id)}"><code>${esc(shortId(x.call_id))}</code></a>${x.path ? ` <span class="muted">${esc(x.path.replace('/onchain/networks/solana', '…'))}</span>` : ''}</li>`).join('')}</ul></section>` : ''}
  <section class="blk" aria-labelledby="anc-h"><h3 id="anc-h" class="sect">Anchor</h3>${anchorLine}</section>

  <section class="blk" id="figures" aria-labelledby="fig-h"><h3 id="fig-h" class="sect">The record behind it</h3>
    <div class="tablewrap"><table class="figtable figtable--stack"><caption class="sr-only">Every figure in this filing and where it came from</caption>
    <thead><tr><th scope="col">Figure</th><th scope="col">As filed</th><th scope="col">Where it came from</th></tr></thead>
    <tbody>${figs(quant)}${figs(chrome)}</tbody></table></div>
    <p class="muted fine">Filed ${esc(utc(r.filed_at))} · drafter <code>${esc(r.drafter)}</code> · clerk <code>${esc(v.clerk_version)}</code> · filing hash <code title="${esc(r.filing_hash)}">${esc(r.filing_hash.slice(0, 20))}…</code> · pool <code>${esc(r.pool ?? '—')}</code> · mint <code>${esc(r.mint)}</code></p>
  </section>
</article>`;

  return layout({
    title: `${no} — ${plainHead} · Docket`,
    ogTitle: `${no} · ${plainHead.length > 78 ? `${plainHead.slice(0, 77)}…` : plainHead}`,
    ogType: 'article',
    description: `${plainHead}. Filed ${utc(r.filed_at)}; every figure links to its stored CoinGecko call.`,
    path: `/f/${no}`,
    body,
    scripts: ['/static/app.js'],
    head: `<link rel="canonical" href="/f/${esc(no)}">\n<meta property="article:published_time" content="${esc(r.filed_at)}">`,
  });
}

function ladder(v: FilingView): string {
  const rank = v.chain.rank;
  const steps = [
    { ok: true, t: 'CoinGecko event row', d: 'The pool’s liquidity_events call returned this transaction (stored call).' },
    { ok: rank >= 1, t: 'Signature on Solana mainnet', d: 'getTransaction on a public RPC returned the same signature.' },
    { ok: rank >= 2, t: 'Block time equal', d: 'The RPC’s blockTime equals CoinGecko’s block_timestamp.' },
    { ok: rank >= 3, t: 'Amounts equal', d: 'The pool’s own token accounts in the transaction changed by exactly the base and quote amounts CoinGecko lists (pre/post token balances, jsonParsed).' },
  ];
  return `<ol class="ladder" aria-label="Chain check levels">${steps.map((s, i) => `<li class="${s.ok ? 'on' : 'off'}"><span class="ladder__n">${s.ok ? '✓' : i + 1}</span><span><strong>${esc(s.t)}</strong><br><span class="muted">${esc(s.d)}</span></span></li>`).join('')}</ol>
  <p>${esc(v.chain.text)} ${v.chain.call_id ? `<a href="/c/${esc(v.chain.call_id)}">the stored RPC response</a>` : ''}</p>`;
}

// ---------- /t/<mint> ----------
export function tokenPage(c: Ctx, mint: string): string | null {
  const floor: number = c.forms['LIQ-1'].liq_event_usd;
  const sh = tokenSheet(c.db, mint, floor);
  if (!sh) return null;
  const opened = sh.entries.find((e) => e.form === 'OPEN-0');
  const wh = withheldList(c.db, { mint, limit: 20 });
  const body = `<article class="sheet sheet--docket" aria-labelledby="t-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · docket sheet</nav>
  <header class="sheet__head"><div><p class="eyebrow">Docket sheet${sh.admitted ? ' · admitted by request' : ' · core universe'}</p>
  <h1 id="t-h" class="title">${esc(sh.name ?? shortMint(mint))}</h1>
  <p class="muted"><code>${esc(mint)}</code>${sh.pool ? ` · pool <code>${esc(shortMint(sh.pool))}</code>` : ''}${sh.dex ? ` on ${esc(sh.dex)}` : ''}</p></div></header>
  <dl class="stats stats--sheet" aria-label="What the clerk does for this token">
    <div><dt>filings on this sheet</dt><dd>${sh.entries.length} <span class="tag">ledger</span></dd></div>
    <div><dt>watched since</dt><dd>${esc(utc(opened?.filed_at ?? sh.entries[sh.entries.length - 1]?.filed_at ?? null))}</dd></div>
    <div><dt>checked</dt><dd>every ${c.forms.cadence.snapshot_s} s, last at ${esc(hhmmss(sh.last_snapshot_at))}</dd></div>
    <div><dt>next anchor</dt><dd>${sh.entries[0] ? esc(nextSealIso(new Date(c.now()).toISOString())) : '—'} — the hour root is posted as a Solana memo</dd></div>
  </dl>
  <ol class="rows rows--sheet">${sh.entries.map((r) => row(c.db, r)).join('\n')}</ol>
  <p class="nothing">${sh.last_event_filing
    ? `Last event filed: <a href="/f/${esc(sh.last_event_filing.no)}">${esc(sh.last_event_filing.no)}</a> at ${esc(utc(sh.last_event_filing.filed_at))}.`
    : `Nothing filed at or above <strong>$${fmtInt(floor)}</strong> on this pool since ${esc(utc(opened?.filed_at ?? sh.entries[0]?.filed_at ?? null))}.`}
  <span class="muted">Scope: the top pool only · floor $${fmtInt(floor)} (<code>config/forms.json</code>) · pools/multi snapshot every ${c.forms.cadence.snapshot_s} s, last at ${esc(hhmmss(sh.last_snapshot_at))}. An empty window is a real state, not a missing one.</span></p>
  ${wh.length ? `<section class="blk"><h3 class="sect">Drafts the Clerk struck for this token</h3><ul class="plainlist">${wh.map((w) => `<li><a href="/withheld#d${w.id}"><code>${esc(w.reason)}</code></a> · ${esc(hhmmss(w.at))}</li>`).join('')}</ul></section>` : ''}
  <p class="actions"><a class="btn" href="/api/v1/token/${esc(mint)}">JSON</a> <a class="btn" href="/feed/t/${esc(mint)}.atom">Atom feed for this token</a> <a class="btn" href="/feed/t/${esc(mint)}.json">JSON feed</a></p>
</article>`;
  return layout({ title: `${sh.name ?? shortMint(mint)} — docket sheet · Docket`, path: `/t/${mint}`, description: `Every filing on record for ${sh.name ?? mint}.`, body, scripts: ['/static/app.js'], head: `<link rel="alternate" type="application/atom+xml" title="Docket — ${esc(sh.name ?? shortMint(mint))}" href="/feed/t/${esc(mint)}.atom">` });
}

// ---------- /verify/<no> ----------
export function verifyPage(c: Ctx, no: string): string | null {
  const r = c.db.prepare(`SELECT no, form, filed_at, seq FROM filings WHERE no=?`).get(no) as { no: string; form: string; filed_at: string; seq: number } | undefined;
  if (!r) return null;
  const steps: [string, string][] = [
    ['calls', 'Fetch the stored CoinGecko / Solana RPC responses this filing cites'],
    ['bodies', 'Recompute each response’s SHA-256 in this browser and compare it with the hash the filing committed to'],
    ['pointers', 'Read each cited value out of its stored response and compare it with the figure as filed'],
    ['filing', 'Recompute the filing hash (RFC 8785 canonical JSON → SHA-256) from the stored record'],
    ['merkle', 'Recompute the hour’s Merkle root from the filing hashes it sealed'],
    ['memo', 'Fetch the anchor transaction from a public Solana RPC and decode its memo'],
    ['match', 'Compare the on-chain memo with the root computed here, byte for byte'],
  ];
  const body = `<article class="sheet" aria-labelledby="v-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · <a href="/f/${esc(no)}">${esc(no)}</a> · verify</nav>
  <header class="sheet__head"><div><p class="eyebrow">Verification, run in your browser</p><h1 id="v-h" class="title">Check <span class="no">${esc(no)}</span></h1></div></header>
  <p class="lede">No tick on this page is taken on the server’s word. The checks below run <strong>in your browser</strong> against the stored record and a public Solana RPC; each tick is a recomputation, and a mismatch names exactly which hash differs.</p>
  <ol id="vsteps" class="vsteps" data-no="${esc(no)}">${steps.map(([k, t], i) => `<li id="vs-${k}" class="vstep vstep--wait"><span class="vstep__n">${i + 1}</span><span class="vstep__t">${esc(t)}<span class="vstep__d"></span></span></li>`).join('')}</ol>
  <div id="vresult" class="vresult" role="status" aria-live="polite"></div>
  <div id="vdiff" class="vdiff" hidden></div>
  <noscript><p class="banner">This page recomputes in your browser, which needs JavaScript. Without it, <a href="/api/v1/verify/${esc(no)}">the verification bundle</a> holds every input and the algorithm is two sentences: <code>sha256(canonical_json(record))</code>, then a domain-separated Merkle tree (<code>0x00</code> leaf, <code>0x01</code> node, odd node carried up).</p></noscript>
  <section class="blk"><h3 class="sect">What this proves — and what it does not</h3>
  <p><strong>Record integrity:</strong> this filing, and the filings sealed with it, are byte-for-byte what the Clerk wrote before the anchor transaction landed — we did not edit them afterwards. <strong>It does not prove</strong> that CoinGecko’s response was correct or that the event happened as reported; the stored response is what was <em>cited</em>. Where a Solana check is shown it is a second channel for the signature and block time only.</p></section>
  <div class="actions"><a class="btn" href="/api/v1/verify/${esc(no)}">Verification bundle (JSON)</a> <a class="btn" href="/f/${esc(no)}">Back to the filing</a></div>
</article>`;
  return layout({ title: `Verify ${no} · Docket`, path: `/verify/${no}`, body, scripts: ['/static/verify.js'], description: `Recompute the hash, the Merkle root and the Solana memo for ${no} in your browser.` });
}

// ---------- /withheld ----------
export function withheldPage(c: Ctx): string {
  const counts = withheldCounts(c.db);
  const organic = withheldList(c.db, { mode: 'organic', limit: 80 });
  const drill = withheldList(c.db, { mode: 'drill', limit: 40 });
  const total = counts.reduce((a, x) => a + x.n, 0);
  const filedDrafts = (c.db.prepare(`SELECT COUNT(*) n FROM drafts WHERE verdict='filed' AND mode='organic'`).get() as { n: number }).n;
  const draftOf = (w: (typeof organic)[number]) => {
    const t = esc(w.context).replace(/\{\{fact:([^}]*)\}\}/g, '<span class="slot">$1</span>');
    return `<li class="struck" id="d${w.id}">
    <div class="struck__head"><span class="stamp stamp--withheld stamp--small" role="img" aria-label="Withheld"><span class="stamp__word">WITHHELD</span><span class="stamp__line">${esc(hhmmss(w.at))}</span></span>
    <span><code class="reason">${esc(w.reason)}</code>${w.word ? ` <span class="muted">word: <code>${esc(w.word)}</code></span>` : ''}${w.subject_mint ? ` · for <a href="/t/${esc(w.subject_mint)}">${esc(shortMint(w.subject_mint))}</a> (${esc(w.subject_form ?? '')})` : ''}</span></div>
    <p class="struck__text"><s>${t || '<span class="muted">(no draft text stored)</span>'}</s></p>
    <p class="muted fine">${esc(REASON_TEXT[w.reason] ?? w.reason)} · drafter <code>${esc(w.model ?? '—')}</code> · every digit in the stored draft is masked <code>█</code>; the offending value itself is never stored or shown.</p></li>`;
  };
  const body = `<section class="sheet" aria-labelledby="w-h">
  <header class="sheet__head"><div><p class="eyebrow">The visible agency</p><h1 id="w-h" class="title">Withheld by the Clerk</h1></div></header>
  <p class="lede">The drafting model writes sentences; the Clerk files only those that pass. Here are the drafts it struck — ${fmtInt(total)} organic so far, against ${fmtInt(filedDrafts)} model drafts it accepted. A struck draft never reaches the ledger: the Clerk asks again with the reason, and only if no draft passes does it file from its own labelled template.</p>
  <ul class="reasons">${counts.map((x) => `<li><code>${esc(x.reason)}</code> <strong>${x.n}</strong><span class="muted"> ${esc(REASON_TEXT[x.reason] ?? '')}</span></li>`).join('') || '<li class="muted">Nothing withheld yet.</li>'}</ul>
  <h2 class="sect">Organic — real drafts from live filings</h2>
  <ol class="struck-list">${organic.map(draftOf).join('\n') || '<li class="empty">None.</li>'}</ol>
  <h2 id="drill" class="sect">Drills — deliberately bad drafts (never counted as organic)</h2>
  ${drill.length ? `<ol class="struck-list">${drill.map(draftOf).join('\n')}</ol>` : '<p class="empty">No drill has been run on this ledger. A drill would inject a draft with a made-up number to show the gate firing on demand; it would appear here <code>DRILL</code>-labelled and be excluded from every organic count.</p>'}
</section>`;
  return layout({ title: 'Withheld drafts · Docket', path: '/withheld', body, description: 'Every draft the Clerk struck, with the reason code — numbers masked.' });
}

// ---------- /integrations/verify ----------
export function integrationsPage(c: Ctx): string {
  const v = integrationsView(c.db, c.now());
  const cr = c.forms.credits;
  const pct = (n: number, d: number) => Math.min(100, Math.round((n / d) * 100));
  const meter = (label: string, n: number, cap: number, note: string) =>
    `<div class="meter"><div class="meter__top"><span>${esc(label)}</span><span><strong>${fmtInt(n)}</strong> / ${fmtInt(cap)}</span></div><div class="meter__bar" role="progressbar" aria-valuenow="${n}" aria-valuemin="0" aria-valuemax="${cap}" aria-label="${esc(label)}"><span style="width:${pct(n, cap)}%"></span></div><p class="muted fine">${esc(note)}</p></div>`;
  const body = `<section class="sheet" aria-labelledby="i-h">
  <header class="sheet__head"><div><p class="eyebrow">CoinGecko is the engine</p><h1 id="i-h" class="title">Integrations · verify</h1></div></header>
  <p class="lede">Every cited figure on this site was read from a stored call. This page is the raw stream: the last 50 calls with endpoint, status, credits and latency, each linking to its stored body — plus Docket’s own credit count, the pre-registered thresholds, and which endpoint families the worker has actually hit.</p>
  <div class="meters">
    ${meter('Credits today (UTC) — Docket’s own count', v.credits_today, cr.worker_daily_cap, `Hard cap ${fmtInt(cr.worker_daily_cap)}/day: the worker stops at ${fmtInt(cr.worker_daily_cap - cr.interactive_ringfence_daily)}, leaving ${fmtInt(cr.interactive_ringfence_daily)} ring-fenced for admissions.`)}
    ${meter('Credits this month — Docket’s own count', v.credits_month, 160000, 'Monthly sub-cap 160,000 of a key shared with other entries. The account-wide /key reading is private by design: it would expose them, and it is never labelled as Docket’s spend.')}
  </div>
  <h2 class="sect">Endpoint families hit</h2>
  <div class="tablewrap"><table class="figtable"><thead><tr><th scope="col">Family</th><th scope="col">Last call</th><th scope="col">Last hour</th><th scope="col">Total</th><th scope="col">Credits</th></tr></thead><tbody>
  ${v.families.map((f) => `<tr><th scope="row"><code>${esc(f.family)}</code></th><td>${f.last_at ? esc(utc(f.last_at)) : '<span class="before">not yet hit</span>'}</td><td class="num">${f.last_hour_calls}</td><td class="num">${fmtInt(f.total)}</td><td class="num">${fmtInt(f.credits)}</td></tr>`).join('')}
  </tbody></table></div>
  <h2 class="sect">The last 50 stored calls</h2>
  <div class="tablewrap"><table class="figtable calls-table"><thead><tr><th scope="col">Time (UTC)</th><th scope="col">Source</th><th scope="col">Endpoint</th><th scope="col">Status</th><th scope="col">Credits</th><th scope="col">Latency</th><th scope="col">Body</th></tr></thead><tbody>
  ${v.calls.map((k) => `<tr><td>${esc(k.fetched_at.slice(11, 19))}</td><td>${esc(k.source === 'solana_rpc' ? 'Solana RPC' : 'CoinGecko')}</td><td><code>${esc(k.path_short)}</code></td><td class="num${k.status >= 400 ? ' w' : ''}">${k.status}</td><td class="num">${k.credits}</td><td class="num">${k.latency_ms ?? '—'} ms</td><td><a href="/c/${esc(k.id)}"><code>${esc(shortId(k.id))}</code></a></td></tr>`).join('')}
  </tbody></table></div>
  <h2 class="sect">Pre-registered thresholds</h2>
  <p class="muted">Constants committed before the first data call. Any change is dated in <code>config/forms.json</code>, and no run was ever re-scored with tuned values.</p>
  <dl class="stats">
    <div><dt>LIQ-1 floor (<code>liq_event_usd</code>)</dt><dd>$${fmtInt(c.forms['LIQ-1'].liq_event_usd)} <span class="muted">· amended once, dated</span></dd></div>
    <div><dt>snapshot cadence</dt><dd>${c.forms.cadence.snapshot_s} s · sweep every ${c.forms.cadence.sweep_min} min</dd></div>
    <div><dt>rechecks after</dt><dd>${c.forms.cadence.recheck_lag_s.join(' · ')} s</dd></div>
    <div><dt>trigger cooldown</dt><dd>${c.forms['LIQ-1'].cooldown_s} s per pool</dd></div>
    <div><dt>trigger budget</dt><dd>${fmtInt(c.forms['LIQ-1'].trigger_budget_per_day)} calls/day, paced</dd></div>
    <div><dt>admission</dt><dd>${c.forms.admission.user_slots} user slots (${(c.forms.admission as { wallet_slots?: number }).wallet_slots ?? 0} shared with wallet lookups) · ${c.forms.admission.per_ip_per_hour}/IP/h · ${c.forms.admission.global_per_day}/day · pasted-pool cap $${fmtInt(c.forms.admission.paste_reserve_max_usd)}</dd></div>
  </dl>
  <h2 class="sect">Checks that filed nothing</h2>
  <p class="muted">${v.check_counts.map((x) => `<code>${esc(x.result)}</code> ${fmtInt(x.n)}`).join(' · ') || 'None yet.'} — a reserve move with no event row is re-checked and, if still empty, files nothing; it is listed here, not hidden.</p>
  ${v.unfiled_checks.length ? `<ul class="plainlist mono">${v.unfiled_checks.map((x) => `<li>${esc(x.at.slice(11, 19))} · <code>${esc(shortMint(x.pool))}</code> · ${esc(x.via)} · ${esc(x.result)}${x.note ? ` — ${esc(x.note)}` : ''}</li>`).join('')}</ul>` : ''}
</section>`;
  return layout({ title: 'Integrations · verify · Docket', path: '/integrations/verify', body, description: 'The raw CoinGecko call stream behind every figure: endpoint, status, credits, latency, stored body.' });
}

// ---------- /c/<call id> ----------
/** The request as sent. CoinGecko calls store query params as an object; Solana RPC calls store the JSON-RPC params array. */
function requestLine(m: { source: string; path: string; params: unknown }): string {
  if (m.source === 'solana_rpc') {
    const [host, method] = m.path.split('#');
    return `POST https://${host} ${method ?? ''} ${JSON.stringify(m.params)}`.slice(0, 400);
  }
  const path = m.path.length > 140 ? m.path.slice(0, 96) + `… (${m.path.split(',').length} addresses)` : m.path;
  const qs = m.params && typeof m.params === 'object' && !Array.isArray(m.params) && Object.keys(m.params as object).length ? '?' + new URLSearchParams(m.params as Record<string, string>).toString() : '';
  return `GET ${path}${qs}`;
}
export function callPage(c: Ctx, id: string, pointer: string | null, full: boolean): string | null {
  const k = rawCall(c.db, id);
  if (!k) return null;
  const j = renderJson(k.text, pointer, { full });
  const cited = citedBy(c.db, id);
  const m = k.meta;
  const body = `<article class="sheet" aria-labelledby="c-h">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Ledger</a> · stored call</nav>
  <header class="sheet__head"><div><p class="eyebrow">${m.source === 'solana_rpc' ? 'Solana JSON-RPC response' : 'CoinGecko API response'}, stored verbatim</p><h1 id="c-h" class="title"><code class="id">${esc(id)}</code></h1></div></header>
  <dl class="stats stats--wide">
    <div><dt>Request</dt><dd><code>${esc(requestLine(m))}</code> <span class="muted">${m.source === 'solana_rpc' ? '(public RPC; no key involved)' : '(API key never stored)'}</span></dd></div>
    <div><dt>Fetched</dt><dd>${esc(utc(m.fetched_at))} · HTTP ${m.status} · ${m.latency_ms ?? '—'} ms · ${m.credits} credit${m.credits === 1 ? '' : 's'}</dd></div>
    <div><dt>SHA-256 of the body</dt><dd><code class="hash">${esc(m.body_sha256)}</code> <button class="btn btn--tiny" type="button" id="hashcheck" data-url="/api/v1/calls/${esc(id)}/raw" data-sha="${esc(m.body_sha256)}">Recompute here</button> <span id="hashout" class="muted"></span></dd></div>
    <div><dt>Cited by</dt><dd>${cited.map((x) => `<a href="/f/${esc(x.no)}">${esc(x.no)}</a>`).join(' · ') || '<span class="muted">no filing</span>'}</dd></div>
  </dl>
  ${pointer ? `<p class="hint">${j.hitFound ? 'The value this filing cited is marked below' : 'The cited pointer did not resolve in this body'}: <code class="ptr">${esc(pointer)}</code></p>` : ''}
  <pre class="json" tabindex="0" aria-label="Stored response body">${j.html}</pre>
  <p class="actions">${j.omitted ? `<a class="btn" href="/c/${esc(id)}${pointer ? `?p=${encodeURIComponent(pointer)}&` : '?'}full=1${pointer ? '#hit' : ''}">Show all ${fmtInt(j.total)} lines</a> ` : ''}<a class="btn" href="/api/v1/calls/${esc(id)}/raw">Raw bytes</a> <a class="btn" href="/api/v1/calls/${esc(id)}">JSON with metadata</a></p>
</article>`;
  return layout({ title: `${id} · stored call · Docket`, path: `/c/${id}`, body, scripts: ['/static/app.js'], description: 'A stored API response, exactly as returned, with its SHA-256.' });
}

export { notFound };

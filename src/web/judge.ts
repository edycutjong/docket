// /judge — a guided three-minute tour for one reader: the judge. No keys, no wallet, no cookies. Every number on it is
// either read live from the ledger at request time (and labelled "live") or is a committed figure with its file named.
import { featuredFiling, ledgerGaps, ledgerStats, type LedgerGap } from './data.js';
import { esc, layout, utc } from './html.js';
import type { Ctx } from './pages.js';

const fmtInt = (n: number) => n.toLocaleString('en-US');
const REPO = 'https://github.com/edycutjong/docket';
const blob = (p: string) => `${REPO}/blob/main/${p}`;
const VERIFY_CMD = 'git clone https://github.com/edycutjong/docket && cd docket && npm ci\nnpx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain';

function dur(s: number): string {
  if (s < 120) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const gapRow = (g: LedgerGap, open = false) =>
  `<tr><td>${esc(utc(g.from))}</td><td>${open ? '<em>now — no snapshot yet</em>' : esc(utc(g.to))}</td><td class="num">${esc(dur(g.seconds))}</td></tr>`;

export function judgePage(c: Ctx): string {
  const now = c.now();
  const s = ledgerStats(c.db, { audit: c.audit, coreUniverse: c.coreUniverse, now });
  const gaps = ledgerGaps(c.db, { now });
  const feat = featuredFiling(c.db);
  const has88 = !!c.db.prepare(`SELECT 1 FROM filings WHERE no='DKT-2026-000088'`).get();
  const ev = feat?.no ?? s.last_filing?.no ?? null;
  const at = now.toISOString().slice(11, 16);
  const live = (k: string, v: string) => `<b data-live="${k}">${v}</b>`;

  const steps: [string, string, string][] = [];
  if (ev) {
    steps.push([`/f/${ev}`, 'Open a real event filing', `Blue figures are read from CoinGecko: click one and you land on the stored response, with the value marked at its JSON pointer.${has88 && ev !== 'DKT-2026-000088' ? ' The one in the screenshots and the video is <a href="/f/DKT-2026-000088">DKT-2026-000088</a>.' : ''}`]);
    steps.push([`/verify/${ev}`, 'Re-check it in your browser', 'Your browser re-hashes every stored body, re-reads every cited value, rebuilds the hour’s Merkle root and reads the memo straight from a public Solana RPC. Our server is not trusted for any step.']);
  }
  steps.push(['/withheld', 'See what the Clerk refused to file', 'Real model drafts struck for a digit in prose, a number word or a claim the facts do not support — each with its reason code.']);
  steps.push(['/about#verify', 'Break it on purpose', 'On the landing page, press “Tamper”: one digit changes in the page’s copy of a real filing, and the same check goes red.']);
  steps.push(['/integrations/verify', 'Watch the CoinGecko calls', 'The last 50 calls with endpoint, status, credits and latency, each opening its stored body; the credit meters are the worker’s own count.']);
  steps.push(['/my', 'Try it on any wallet (optional)', 'Paste any public Solana address: you see the filings about tokens it holds. No signature, no transaction; one lookup spends one CoinGecko credit of a shared key, so please try it once.']);

  const tour = steps
    .map(([href, t, d], i) => `<li><span class="jt__n">${i + 1}</span><div><a class="jt__a" href="${esc(href)}">${esc(t)} <code>${esc(href)}</code></a><p>${d}</p></div></li>`)
    .join('\n');

  const body = `<section class="sheet judge" aria-labelledby="j-h">
  <header class="sheet__head"><div><p class="eyebrow">For judges · three minutes · no key, no wallet</p>
  <h1 id="j-h" class="title">Docket files a numbered report when a long-tail Solana pool’s liquidity is pulled. Every figure links to the CoinGecko response it was read from; each hour’s Merkle root is anchored on Solana mainnet.</h1></div></header>
  <p class="lede">A model drafts the words; plain code — the Clerk — fills every number from a stored response and refuses any draft that brings its own. Below: what to click, the ledger’s live numbers, one command that checks a filing without our server, and what is not done.</p>

  <h2 class="sect">The 3-minute path</h2>
  <ol class="jt">${tour}</ol>

  <h2 class="sect">Live from the ledger <span class="muted fine">· read at ${esc(at)} UTC, this request</span></h2>
  <dl class="stats">
    <div><dt>filings on the record</dt><dd>${live('filings', fmtInt(s.filings))} <span class="muted fine">${fmtInt(s.event_filings)} liquidity-event filings · ${fmtInt(s.opening_statements)} opening statements</span></dd></div>
    <div><dt>model drafts struck (organic)</dt><dd>${live('withheld', fmtInt(s.withheld_organic))} <a class="fine" href="/withheld">see them</a></dd></div>
    <div><dt>unbound numerals (live audit)</dt><dd>${s.numerals_unbound === null ? '<span class="muted">audit not run in this process</span>' : `${live('unbound', String(s.numerals_unbound))} of ${fmtInt(s.audited_filings ?? 0)} filings`}</dd></div>
    <div><dt>hourly roots on mainnet</dt><dd>${live('anchors', fmtInt(s.anchors_confirmed))} <span class="muted fine">${fmtInt(s.filings_anchored)} of ${fmtInt(s.filings)} filings sealed</span></dd></div>
    <div><dt>block time → filing, within 5 min</dt><dd>${s.live_latency.p50 === null ? '—' : `${live('p50', `p50 ${s.live_latency.p50} s`)} <span class="muted fine">n=${s.live_latency.n}; ${fmtInt(s.late_event_filings)} later filings counted apart, not dropped</span>`}</dd></div>
    <div><dt>worker heartbeat</dt><dd>${s.heartbeat.age_s === null ? '—' : `${live('heartbeat', `${s.heartbeat.age_s} s ago`)} · ${esc(s.heartbeat.state)}`}</dd></div>
    <div><dt>pools watched</dt><dd>${live('pools', String(s.universe.core + s.universe.admitted))} <span class="muted fine">${s.universe.core} core + ${s.universe.admitted} admitted</span></dd></div>
    <div><dt>last filing</dt><dd>${s.last_filing ? `<a href="/f/${esc(s.last_filing.no)}">${esc(s.last_filing.no)}</a> · ${esc(utc(s.last_filing.filed_at))}` : '—'}</dd></div>
  </dl>
  <p class="muted fine">The same figures as JSON: <a href="/api/v1/ledger"><code>/api/v1/ledger</code></a>. Quiet hours are real: liquidity events on the watched pools are rare, and the worker files only what it sees.</p>

  <h2 class="sect">Check a filing without trusting us</h2>
  <p>On any machine with Node ≥ 22: the check itself takes about a second once <code>npm ci</code> is done. It recomputes a real filing from its stored CoinGecko and RPC bodies to the RFC 8785 filing hash, the hour’s Merkle root and the memo text, then reads the anchor transaction back from Solana mainnet. Last line: <code>VERIFIED DKT-2026-000092: every step passed</code>.</p>
  <pre class="cmd" id="verify-cmd" tabindex="0">${esc(VERIFY_CMD)}</pre>
  <p class="muted fine">The same check runs in CI on every push to <code>main</code> (<a href="${REPO}/actions/workflows/ci.yml">Stage 3</a>). Committed output for the screenshot filing: <a href="${blob('evidence/verify/DKT-2026-000088.check.txt')}"><code>evidence/verify/DKT-2026-000088.check.txt</code></a>.</p>

  <h2 class="sect">Evidence, one click each</h2>
  <ul class="jl">
    <li><a href="${blob('docs/PROOF.md')}">docs/PROOF.md</a> — every mainnet anchor transaction with its Solscan link</li>
    <li><a href="/architecture.html">Architecture as built</a> — each box names the file and function that does the work</li>
    <li><a href="${blob('evidence/audit/numerals-docket.json')}">evidence/audit/numerals-docket.json</a> — every filed figure recomputed from stored bodies</li>
    <li><a href="${blob('evidence/evals/eval-agents.json')}">evidence/evals/eval-agents.json</a> — agent evals on recorded fixtures</li>
    <li><a href="${blob('docs/KILLTEST.md')}">docs/KILLTEST.md</a> — the pre-registered test, both runs, published as failed</li>
    <li><a href="${blob('docs/DX-REPORT.md')}">docs/DX-REPORT.md</a> — building on the CoinGecko API, dated</li>
    <li><a href="https://youtu.be/NiJ8Jz3abK4">Demo video (2:59)</a> · <a href="${REPO}">Source on GitHub</a> · <a href="/about">Landing page</a> · <a href="/feed.atom">Atom feed</a></li>
  </ul>

  <h2 class="sect">Gaps in the record <span class="muted fine">· live</span></h2>
  <p>The worker takes a pool snapshot every 60 s while it runs. Every interval longer than 90 s without one is listed here, from the ledger itself; nothing in a gap is back-filled. Hosted on a VPS since 2026-12-13 02:52 UTC; before that it ran on the team’s Mac (the 13 Dec 02:15 gap is that Mac’s reboot; the 02:50 one is the move, during which the worker itself was down 62 s).</p>
  ${gaps.gaps.length || gaps.open ? `<div class="jtab"><table><thead><tr><th>last snapshot before</th><th>first snapshot after</th><th class="num">gap</th></tr></thead><tbody>${gaps.gaps.map((g) => gapRow(g)).join('')}${gaps.open ? gapRow(gaps.open, true) : ''}</tbody></table></div>
  <p class="muted fine">${fmtInt(gaps.gaps.length)} closed gaps, ${esc(dur(gaps.total_s))} in total, over ${fmtInt(gaps.snapshots)} snapshots since ${esc(utc(gaps.first))}.</p>` : `<p class="muted">No gap longer than 90 s on this ledger${gaps.snapshots ? '' : ' (no pool snapshots yet)'}.</p>`}

  <h2 class="sect">What is not done, said first</h2>
  <ul class="jl">
    <li><b>The pre-registered 6-hour kill test missed its bar on both runs</b> (run 2: 6 events within 5 minutes, 10 needed). We kept building and say so; the bar was not changed (<a href="${blob('docs/KILLTEST.md')}">KILLTEST.md</a>).</li>
    <li><b>No outside users yet.</b> The public URL is new; the wallet flow was tested with a scripted stand-in, not a real extension.</li>
    <li><b>Coverage is CoinGecko’s:</b> <code>liquidity_events</code> answers for 3 of the 35 Solana DEXes we could test, so Raydium and Orca pools cannot be filed.</li>
    <li><b>The Investigator’s follow-up tools are barely exercised</b>; pool trades were never called.</li>
    <li><b>Not built, not claimed:</b> holder-concentration filings, push notifications, releasing idle admission slots.</li>
  </ul>
  <p class="muted fine">The full list (10 items) is the README’s <a href="${REPO}#honest-limits-10">Honest limits</a>. Docket attests what CoinGecko returned and when — not that the response was true.</p>
</section>`;

  return layout({
    title: 'Judge tour · Docket',
    path: '/judge',
    body,
    description: 'Three minutes, no key: what to click, live ledger numbers, the keyless verify command, and what is not done.',
    head: `<style>
.judge .title{font-size:clamp(24px,3.4vw,34px);line-height:1.2;max-width:34ch}
.jt{list-style:none;padding:0;margin:0;display:grid;gap:14px}
.jt li{display:grid;grid-template-columns:40px 1fr;gap:12px;align-items:start}
.jt__n{font:700 22px/40px var(--font-display);width:40px;height:40px;text-align:center;border:1.5px solid var(--after);color:var(--after)}
.jt__a{font-weight:600;font-size:17px}
.jt__a code{font-weight:400;font-size:14px;margin-left:6px}
.jt p{margin:4px 0 0;max-width:var(--measure)}
.cmd{background:var(--ink);color:var(--bg);padding:14px 16px;overflow-x:auto;font:14px/1.6 var(--font-data);white-space:pre}
.cmd:focus-visible{outline:2px solid var(--after);outline-offset:2px}
.jl{padding-left:20px;max-width:var(--measure)}
.jl li{margin:6px 0}
.jtab{overflow-x:auto}
.jtab table{border-collapse:collapse;min-width:520px;font-size:15px}
.jtab th,.jtab td{text-align:left;padding:6px 14px 6px 0;border-bottom:1px solid var(--rule)}
.jtab .num{text-align:right}
</style>`,
  });
}

// Server-side HTML helpers. Every dynamic string goes through esc(); pages are readable with JavaScript off.
import type { Fact } from '../worker/facts.js';
import type { FilingView } from './data.js';
import { ATTRIBUTION } from './data.js';

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const utc = (iso: string | null | undefined): string => (iso ? iso.replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '') + ' UTC' : '—');
export const hhmmss = (iso: string | null | undefined): string => (iso ? iso.slice(11, 19) + ' UTC' : '—');
export const shortId = (id: string): string => (id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id);
export const shortMint = (m: string): string => (m.length > 12 ? `${m.slice(0, 4)}…${m.slice(-4)}` : m);

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const solscanTx = (sig: string) => `https://solscan.io/tx/${encodeURIComponent(sig)}`;
export const solscanAcct = (a: string) => `https://solscan.io/account/${encodeURIComponent(a)}`;

// ---------- the filing stamp (signature element) ----------
export function stamp(o: { no: string; at: string; kind?: 'filed' | 'withheld'; animate?: boolean; small?: boolean }): string {
  const w = o.kind === 'withheld';
  return `<div class="stamp${w ? ' stamp--withheld' : ''}${o.animate ? ' stamp--press' : ''}${o.small ? ' stamp--small' : ''}" role="img" aria-label="${w ? 'Withheld' : 'Filed'} ${esc(utc(o.at))}, ${esc(o.no)}">
  <span class="stamp__word">${w ? 'WITHHELD' : 'FILED'}</span>
  <span class="stamp__line">${esc(hhmmss(o.at))} · ${esc(o.no)}</span>
</div>`;
}

export const STAMP_MARK = `<svg class="mark" viewBox="0 0 64 44" aria-hidden="true" focusable="false"><g transform="rotate(-3 32 22)"><rect x="3" y="4" width="58" height="36" rx="2" fill="none" stroke="currentColor" stroke-width="2.5"/><rect x="7.5" y="8.5" width="49" height="27" rx="1" fill="none" stroke="currentColor" stroke-width="1"/><text x="32" y="26" text-anchor="middle" font-family="Old Standard TT, Georgia, serif" font-weight="700" font-size="14" letter-spacing="1.5" fill="currentColor">FILED</text></g></svg>`;

// ---------- chips ----------
const FIGURE_ORDER = ['volume', 'base_amount', 'quote_amount', 'reserve_before', 'reserve_after', 'share'];
export const factRank = (f: Fact) => {
  const i = FIGURE_ORDER.indexOf(f.id);
  return i === -1 ? 100 : i;
};
const QUANT = new Set(['cg', 'derived', 'chain']);

/** The tooltip for a chip: endpoint + fetched-at (from the stored call), or the derivation. */
/** a multi-pool call lists up to 50 mint addresses: show the shape in a tooltip, the full URL lives on /c/ */
export function shortPath(p: string): string {
  const q = p.replace('/onchain/networks/solana', '…');
  const m = /^(.*\/pools\/multi\/)([^?]*)(.*)$/.exec(q);
  if (!m) return q.length > 90 ? `${q.slice(0, 87)}…` : q;
  const n = (m[2] ?? '').split(',').length;
  return `${m[1]}(${n} pool${n === 1 ? '' : 's'})${m[3]}`;
}

export function factTip(f: Fact, v: FilingView): string {
  if (f.call_id) {
    const m = v.calls.get(f.call_id);
    if (m) return `${m.source === 'solana_rpc' ? 'Solana RPC' : 'GET'} ${shortPath(m.path)} · fetched ${m.fetched_at.slice(11, 19)} UTC · ${f.call_id}`;
    return f.call_id;
  }
  if (f.type === 'derived') return `derived: ${f.expr}(${(f.inputs ?? []).join(', ')}) — computed by the Clerk from the cited inputs`;
  if (f.type === 'clock') return 'ledger clock — a time the Clerk observed, not CoinGecko data';
  if (f.type === 'count') return 'a count or constant the Clerk made — not CoinGecko data';
  return 'ledger identifier';
}

export function chipHtml(f: Fact, v: FilingView): string {
  const tip = esc(factTip(f, v));
  if (QUANT.has(f.type) && f.call_id) {
    const p = f.pointer ? `?p=${encodeURIComponent(f.pointer)}` : '';
    return `<a class="chip" href="/c/${esc(f.call_id)}${p}#hit" data-tip="${tip}" aria-label="${esc(f.formatted)}, source call ${esc(f.call_id)}"><span class="chip__v">${esc(f.formatted)}</span><span class="chip__id" aria-hidden="true">c_…${esc(f.call_id.slice(-4))}</span></a>`;
  }
  if (f.type === 'derived') {
    const fb = (v as { figBase?: string }).figBase ?? '';
    const ins = (f.inputs ?? []).map((i) => `<a href="${fb}#fig-${esc(i)}">${esc(i)}</a>`).join(' ÷ ');
    return `<a class="chip chip--derived" href="${fb}#fig-${esc(f.id)}" data-tip="${tip}"><span class="chip__v">${esc(f.formatted)}</span><span class="chip__id">derived</span></a><span class="sr-only"> from ${ins}</span>`;
  }
  if (f.type === 'token') {
    return f.call_id
      ? `<a class="tokenq" href="/c/${esc(f.call_id)}${f.pointer ? `?p=${encodeURIComponent(f.pointer)}` : ''}#hit" data-tip="${tip}">${esc(f.formatted)}</a>`
      : `<span class="tokenq">${esc(f.formatted)}</span>`;
  }
  const label = f.type === 'clock' ? 'clock' : f.type === 'count' ? 'ledger' : '';
  return `<span class="plain" data-tip="${tip}">${esc(f.formatted)}${label ? `<sup class="tag">${label}</sup>` : ''}</span>`;
}

/** Render one block (paragraph) of a filing: literal text escaped, every slot a chip. */
export function blockHtml(b: FilingView['blocks'][number], v: FilingView): string {
  let out = '';
  let last = 0;
  for (const s of b.spans) {
    out += esc(b.text.slice(last, s.start));
    out += chipHtml(v.byId.get(s.fact)!, v);
    last = s.end;
  }
  out += esc(b.text.slice(last));
  return out;
}

// ---------- layout ----------
export interface LayoutOpts {
  title: string;
  description?: string;
  path: string;
  body: string;
  /** extra <head> tags (e.g. a per-filing og:image) */
  head?: string;
  scripts?: string[];
  nav?: string;
  canonical?: string;
  bodyClass?: string;
  /** social title when the page <title> is too long to unfurl (a filing headline) */
  ogTitle?: string;
  ogType?: 'website' | 'article';
}

/** the public origin, for absolute og:image / og:url URLs (crawlers ignore relative ones). Set PUBLIC_ORIGIN at deploy time. */
let ORIGIN = (process.env.PUBLIC_ORIGIN ?? '').replace(/\/+$/, '');
/** the server sets this per request (PUBLIC_ORIGIN, else the Host header): rendering is synchronous, so there is no race */
export function setOrigin(o: string): void {
  // strip trailing slashes without a backtracking regex (the Host header is client input; CodeQL js/polynomial-redos)
  let end = o.length;
  while (end > 0 && o.charCodeAt(end - 1) === 47) end--;
  ORIGIN = o.slice(0, end);
}
export const currentOrigin = (): string => ORIGIN;
const NAV = [
  ['/', 'Ledger'],
  ['/my', 'My docket'],
  ['/withheld', 'Withheld'],
  ['/integrations/verify', 'Integrations'],
  ['/about', 'About'],
  ['/judge', 'Judge'],
] as const;

export function layout(o: LayoutOpts): string {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${o.path === href || (href !== '/' && o.path.startsWith(href)) ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const desc = o.description ?? 'An AI agent files numbered reports on long-tail Solana pools: each cited figure tied to its CoinGecko call, sealed on Solana.';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="author" content="Docket">
<meta property="og:title" content="${esc(o.ogTitle ?? o.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="${o.ogType ?? 'website'}">
<meta property="og:url" content="${esc(ORIGIN + o.path)}">
<meta property="og:image" content="${esc(ORIGIN)}/static/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A docket slip drawn from a real filing: two AI drafts struck in red, the third (Liquidity removed: $196,193) stamped FILED DKT-2026-000088 in blue. Each cited figure is filed with its stored call. Data by CoinGecko API.">
<meta property="og:site_name" content="Docket">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(o.ogTitle ?? o.title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image:alt" content="A docket slip drawn from a real filing: two AI drafts struck in red, the third (Liquidity removed: $196,193) stamped FILED DKT-2026-000088 in blue. Each cited figure is filed with its stored call. Data by CoinGecko API.">
<meta name="twitter:image" content="${esc(ORIGIN)}/static/og.png">
<meta name="theme-color" content="#F3EEDF">
<link rel="preload" href="/static/fonts/old-standard-tt-latin-700-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/static/fonts/libre-franklin-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/style.css">
<link rel="alternate" type="application/atom+xml" title="Docket — event filings" href="/feed.atom">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
${o.head ?? ''}
</head>
<body class="${esc(o.bodyClass ?? '')}">
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><filter id="ink" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.6"/></filter></svg>
<a class="skip" href="#main">Skip to the record</a>
<header class="top">
  <div class="wrap top__in">
    <a class="brand" href="/" aria-label="Docket — home">${STAMP_MARK}<span class="brand__w">Docket</span></a>
    <nav class="nav" aria-label="Primary">${nav}</nav>
  </div>
</header>
<main id="main" class="wrap">
${o.body}
</main>
<footer class="foot">
  <div class="wrap foot__in">
    <p class="foot__attr"><a href="${esc(ATTRIBUTION.url)}" rel="noopener">${esc(ATTRIBUTION.text)}</a> <span class="muted">— every CoinGecko figure on this site links to the stored call it was read from.</span></p>
    <p class="muted foot__fine">Docket attests <em>what CoinGecko returned</em> and when — not that the response was true. “Cited” means a stored call; “verified” is used only for checks Docket itself ran. Not financial advice. <a href="/api/v1/ledger">API</a> · <a href="/feed.atom">Atom</a> · <a href="/feed.json">JSON feed</a></p>
  </div>
</footer>
${(o.scripts ?? []).map((s) => `<script type="module" src="${esc(s)}"></script>`).join('\n')}
</body>
</html>`;
}

export function notFound(path: string, what = 'page'): string {
  return layout({
    title: 'Not on the record — Docket',
    path,
    body: `<section class="sheet sheet--narrow"><p class="eyebrow">404</p><h1 class="title">No such ${esc(what)}</h1><p class="lede">Nothing is filed at <code>${esc(path)}</code>. The ledger never edits or removes an entry, so this was never on the record — or the number is mistyped.</p><p><a class="btn" href="/">Back to the ledger</a></p></section>`,
  });
}

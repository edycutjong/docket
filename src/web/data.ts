// Read model for the web UI. Pure functions over a READ-ONLY connection to the ledger: the worker is the only writer.
// Nothing here computes a CoinGecko-sourced number — it reads facts the Clerk stored, or counts rows.
import Database from 'better-sqlite3';
import { gunzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import type { DB } from '../lib/db.js';
import { joinTemplate, render, type Span } from '../worker/clerk.js';
import { derivedFact, sourcedFact, type Fact } from '../worker/facts.js';
import { format } from '../worker/format.js';
import { memoText } from '../lib/anchor.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export function openRo(path: string): DB {
  if (!existsSync(path)) throw new Error(`ledger not found at ${path} — start the worker first (scripts/worker-launch.sh)`);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  return db;
}

export const EVENT_FORMS = ['LIQ-1', 'HOLD-1'] as const;
export const isEventForm = (f: string) => (EVENT_FORMS as readonly string[]).includes(f);

// ---------- chain-check levels ----------
export interface ChainLevel {
  rank: number; // higher = stronger
  tag: string; // short badge
  text: string;
  call_id: string | null;
}
/** The levels a filing can reach: 0 CoinGecko only · 1 signature ✓ · 2 + block time ✓ · 3 `amounts ✓` (the pool's own token accounts moved by the row's base and quote amounts, P1d). */
export function chainLevel(chainCheck: string | null, form = 'LIQ-1'): ChainLevel {
  if (form !== 'LIQ-1') return { rank: 0, tag: 'state', text: 'An opening statement observes a state; there is no transaction to check.', call_id: null };
  let c: Json = null;
  try {
    c = chainCheck ? JSON.parse(chainCheck) : null;
  } catch {
    /* fall through */
  }
  const call_id = c?.call_id ?? null;
  switch (c?.status) {
    case 'amounts_match':
      return { rank: 3, tag: 'amounts ✓', text: 'The signature is confirmed on Solana mainnet, its block time equals CoinGecko’s, and the pool’s own token accounts changed by exactly the base and quote amounts CoinGecko lists (digit for digit).', call_id };
    case 'amounts_mismatch':
      return { rank: 2, tag: 'signature + block time ✓ · amounts differ', text: 'The signature and block time are confirmed on Solana mainnet; the pool’s token-account changes in the transaction do not equal the amounts CoinGecko lists.', call_id };
    case 'amounts_unchecked':
      return { rank: 2, tag: 'signature + block time ✓', text: 'The transaction signature is confirmed on Solana mainnet and its block time equals CoinGecko’s. The amounts were not checked: the pool’s own token accounts are not both listed in this transaction’s balance changes.', call_id };
    case 'match':
      return { rank: 2, tag: 'signature + block time ✓', text: 'The transaction signature is confirmed on Solana mainnet and its block time equals CoinGecko’s.', call_id };
    case 'time_mismatch':
      return { rank: 1, tag: 'signature ✓ · time differs', text: 'The signature is confirmed on Solana mainnet; its block time differs from CoinGecko’s.', call_id };
    case 'no_block_time':
      return { rank: 1, tag: 'signature ✓', text: 'The signature is confirmed on Solana mainnet; the RPC returned no block time to compare.', call_id };
    case 'tx_error':
      return { rank: 1, tag: 'signature ✓ · tx failed', text: 'The signature is on Solana mainnet but the transaction itself reports an error.', call_id };
    case 'not_found':
      return { rank: 0, tag: 'not found on RPC', text: 'The public RPC did not return the signature; the filing rests on CoinGecko alone.', call_id };
    default:
      return { rank: 0, tag: 'CoinGecko only', text: 'The public RPC was unavailable within the 5 s limit; the filing rests on CoinGecko alone.', call_id };
  }
}

// ---------- anchors ----------
export interface AnchorRow {
  id: number;
  hour_utc: string;
  first_seq: number;
  last_seq: number;
  n_filings: number;
  root_hex: string;
  memo_sig: string | null;
  slot: number | null;
  block_time: string | null;
  status: string;
}
export const anchorFor = (db: DB, seq: number): AnchorRow | null => (db.prepare(`SELECT * FROM anchors WHERE ? BETWEEN first_seq AND last_seq ORDER BY id LIMIT 1`).get(seq) as AnchorRow | undefined) ?? null;
export const nextSealIso = (filedAt: string) => `${new Date(Date.parse(filedAt.slice(0, 13) + ':00:00Z') + 3600_000).toISOString().slice(11, 16)} UTC`;

export interface AnchorState {
  state: 'anchored' | 'pending' | 'unposted';
  label: string;
  anchor: AnchorRow | null;
}
export function anchorState(db: DB, f: { seq: number; filed_at: string }): AnchorState {
  const a = anchorFor(db, f.seq);
  if (a?.status === 'confirmed' && a.memo_sig) return { state: 'anchored', label: 'anchored ✓', anchor: a };
  if (a) return { state: 'pending', label: a.status === 'no_key' ? 'sealed · not posted (no key)' : 'sealed · posting', anchor: a };
  return { state: 'pending', label: `pending · seals ${nextSealIso(f.filed_at)}`, anchor: null };
}

// ---------- filings ----------
export interface FilingRow {
  no: string;
  seq: number;
  form: string;
  mint: string;
  pool: string | null;
  event_time: string | null;
  filed_at: string;
  late_by_s: number | null;
  drafter: string;
  filing_hash: string;
  chain_check: string | null;
  text_rendered: string;
}
export const paragraphs = (text: string) => text.split('\n\n');

export function listFilings(db: DB, o: { forms?: string[]; mint?: string; mints?: string[]; limit?: number; beforeSeq?: number } = {}): FilingRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (o.forms?.length) {
    where.push(`form IN (${o.forms.map(() => '?').join(',')})`);
    args.push(...o.forms);
  }
  if (o.mint) {
    where.push('mint = ?');
    args.push(o.mint);
  }
  if (o.mints) {
    if (!o.mints.length) return [];
    where.push(`mint IN (${o.mints.map(() => '?').join(',')})`);
    args.push(...o.mints);
  }
  if (o.beforeSeq) {
    where.push('seq < ?');
    args.push(o.beforeSeq);
  }
  args.push(Math.min(o.limit ?? 50, 500));
  return db
    .prepare(`SELECT no,seq,form,mint,pool,event_time,filed_at,late_by_s,drafter,filing_hash,chain_check,text_rendered FROM filings ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY seq DESC LIMIT ?`)
    .all(...args) as FilingRow[];
}

export function chipCount(db: DB, no: string): number {
  const r = db.prepare(`SELECT facts_json FROM filings WHERE no=?`).get(no) as { facts_json: string } | undefined;
  if (!r) return 0;
  return (JSON.parse(r.facts_json) as Fact[]).filter((f) => ['cg', 'derived', 'chain'].includes(f.type)).length;
}

export interface CallMeta {
  id: string;
  path: string;
  /** CoinGecko: query params object. Solana RPC: the JSON-RPC params array. */
  params: Record<string, string> | unknown[];
  source: string;
  family: string | null;
  credits: number;
  status: number;
  fetched_at: string;
  latency_ms: number | null;
  body_sha256: string;
}
export function callMeta(db: DB, ids: string[]): Map<string, CallMeta> {
  const out = new Map<string, CallMeta>();
  for (const id of new Set(ids)) {
    const r = db.prepare(`SELECT id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_sha256 FROM calls WHERE id=?`).get(id) as Json;
    if (r) out.set(id, { ...r, params: JSON.parse(r.params_json) });
  }
  return out;
}

export interface FilingView {
  row: Json;
  facts: Fact[];
  byId: Map<string, Fact>;
  template: { headline: string; context: string; label: string; chain: string };
  claim: Json;
  clerk_version: string;
  /** paragraph → rendered text + spans (re-rendered deterministically from template + facts; I3) */
  blocks: { kind: 'headline' | 'context' | 'label' | 'chain'; text: string; spans: Span[] }[];
  calls: Map<string, CallMeta>;
  anchor: AnchorState;
  chain: ChainLevel;
  latency_s: number | null;
}

export function filingView(db: DB, no: string): FilingView | null {
  const row = db.prepare(`SELECT * FROM filings WHERE no = ?`).get(no) as Json | undefined;
  if (!row) return null;
  const facts = JSON.parse(row.facts_json) as Fact[];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const t = JSON.parse(row.template_json) as { clerk_version: string; template: FilingView['template']; claim: Json };
  const blocks: FilingView['blocks'] = [];
  for (const kind of ['headline', 'context', 'label', 'chain'] as const) {
    const tpl = t.template[kind];
    if (!tpl) continue;
    blocks.push({ kind, ...render(tpl, byId) });
  }
  // the stored text must equal the join of the re-rendered blocks — otherwise the page would show something the hash does not cover
  const re = render(joinTemplate(t.template), byId).text;
  if (re !== row.text_rendered) throw new Error(`filing ${no}: stored text differs from its deterministic re-render`);
  const lat = byId.get('latency');
  return {
    row,
    facts,
    byId,
    template: t.template,
    claim: t.claim,
    clerk_version: t.clerk_version,
    blocks,
    calls: callMeta(db, facts.map((f) => f.call_id).filter(Boolean) as string[]),
    anchor: anchorState(db, row),
    chain: chainLevel(row.chain_check, row.form),
    latency_s: lat ? Number(lat.raw) : null,
  };
}

// ---------- ledger header ----------
export interface LedgerStats {
  now: string;
  epoch: string | null;
  first_anchor_at: string | null;
  running_hours: number | null;
  running_basis: 'first anchor' | 'ledger epoch' | 'none';
  filings: number;
  event_filings: number;
  opening_statements: number;
  withheld_organic: number;
  withheld_drill: number;
  template_filings: number;
  template_rate: number | null;
  numerals_unbound: number | null;
  audited_filings: number | null;
  audit_problems: number | null;
  live_latency: { n: number; p50: number | null; p95: number | null; max: number | null };
  /** every LIQ-1 with an event time, late ones included */
  all_latency: { n: number; p50: number | null; p95: number | null };
  late_event_filings: number;
  last_filing: { no: string; filed_at: string; form: string } | null;
  anchors_confirmed: number;
  anchors_total: number;
  filings_anchored: number;
  heartbeat: { at: string | null; age_s: number | null; state: string; reason: string };
  degraded: { is: boolean; reason: string };
  universe: { core: number; admitted: number };
  head_seq: number;
}

const pctile = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]! : null);
const kv = (db: DB, k: string): Json => {
  const r = db.prepare(`SELECT v FROM kv WHERE k=?`).get(k) as { v: string } | undefined;
  return r ? JSON.parse(r.v) : null;
};

export function ledgerStats(db: DB, o: { audit: { unbound: number; filings: number; problems: number } | null; coreUniverse: number; now?: Date }): LedgerStats {
  const now = o.now ?? new Date();
  const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const epoch = kv(db, 'worker_epoch') as string | null;
  const firstAnchor = db.prepare(`SELECT block_time FROM anchors WHERE status='confirmed' AND block_time IS NOT NULL ORDER BY id LIMIT 1`).get() as { block_time: string } | undefined;
  const basis = firstAnchor ? firstAnchor.block_time : epoch;
  const filings = n(`SELECT COUNT(*) n FROM filings`);
  const tpl = n(`SELECT COUNT(*) n FROM filings WHERE drafter='template'`);
  const lat = (db.prepare(`SELECT (julianday(filed_at) - julianday(event_time)) * 86400 AS s FROM filings WHERE form='LIQ-1' AND COALESCE(late_by_s,0)=0 AND event_time IS NOT NULL ORDER BY s`).all() as { s: number }[]).map((r) => Math.round(r.s));
  const allLat = (db.prepare(`SELECT (julianday(filed_at) - julianday(event_time)) * 86400 AS s FROM filings WHERE form='LIQ-1' AND event_time IS NOT NULL ORDER BY s`).all() as { s: number }[]).map((r) => Math.round(r.s));
  const hb = kv(db, 'heartbeat') as Json;
  const st = kv(db, 'status') as Json;
  const hbAge = hb?.at ? Math.round((now.getTime() - Date.parse(hb.at)) / 1000) : null;
  const stale = hbAge === null || hbAge > 180;
  const lastAnchorFilings = n(`SELECT COALESCE(SUM(n_filings),0) n FROM anchors WHERE status='confirmed'`);
  const adm = n(`SELECT COUNT(*) n FROM tokens WHERE tracked=1`);
  const last = db.prepare(`SELECT no, filed_at, form FROM filings ORDER BY seq DESC LIMIT 1`).get() as { no: string; filed_at: string; form: string } | undefined;
  const degradedState = st?.state && st.state !== 'ok';
  return {
    now: now.toISOString(),
    epoch,
    first_anchor_at: firstAnchor?.block_time ?? null,
    running_hours: basis ? Math.max(0, (now.getTime() - Date.parse(basis)) / 3600_000) : null,
    running_basis: firstAnchor ? 'first anchor' : epoch ? 'ledger epoch' : 'none',
    filings,
    event_filings: n(`SELECT COUNT(*) n FROM filings WHERE form IN ('LIQ-1','HOLD-1')`),
    opening_statements: n(`SELECT COUNT(*) n FROM filings WHERE form='OPEN-0'`),
    withheld_organic: n(`SELECT COUNT(*) n FROM drafts WHERE verdict='withheld' AND mode='organic'`),
    withheld_drill: n(`SELECT COUNT(*) n FROM drafts WHERE verdict='withheld' AND mode='drill'`),
    template_filings: tpl,
    template_rate: filings ? tpl / filings : null,
    numerals_unbound: o.audit ? o.audit.unbound : null,
    audited_filings: o.audit ? o.audit.filings : null,
    audit_problems: o.audit ? o.audit.problems : null,
    live_latency: { n: lat.length, p50: pctile(lat, 50), p95: pctile(lat, 95), max: lat.length ? lat[lat.length - 1]! : null },
    all_latency: { n: allLat.length, p50: pctile(allLat, 50), p95: pctile(allLat, 95) },
    late_event_filings: n(`SELECT COUNT(*) n FROM filings WHERE form IN ('LIQ-1','HOLD-1') AND late_by_s > 0`),
    last_filing: last ?? null,
    anchors_confirmed: n(`SELECT COUNT(*) n FROM anchors WHERE status='confirmed'`),
    anchors_total: n(`SELECT COUNT(*) n FROM anchors`),
    filings_anchored: lastAnchorFilings,
    heartbeat: { at: hb?.at ?? null, age_s: hbAge, state: st?.state ?? 'unknown', reason: st?.reason ?? '' },
    degraded: stale
      ? { is: true, reason: hb?.at ? `worker heartbeat is ${hbAge} s old` : 'no worker heartbeat on record' }
      : degradedState
        ? { is: true, reason: `${st.state}${st.reason ? ': ' + st.reason : ''}` }
        : { is: false, reason: '' },
    universe: { core: o.coreUniverse, admitted: adm },
    head_seq: last ? (db.prepare(`SELECT MAX(seq) m FROM filings`).get() as { m: number }).m : 0,
  };
}

/** The headline filing: the newest LIQ-1 filed on time at the highest chain-check level reached (look-back 40). */
export function featuredFiling(db: DB): FilingRow | null {
  const rows = listFilings(db, { forms: ['LIQ-1'], limit: 40 });
  if (!rows.length) return null;
  let best: FilingRow | null = null;
  let bestRank = -1;
  for (const r of rows) {
    const rank = chainLevel(r.chain_check).rank;
    if (rank > bestRank) {
      best = r;
      bestRank = rank;
    }
  }
  return best;
}

// ---------- token docket sheet ----------
export interface TokenSheet {
  mint: string;
  name: string | null;
  pool: string | null;
  dex: string | null;
  entries: FilingRow[];
  last_event_filing: FilingRow | null;
  last_snapshot_at: string | null;
  admitted: boolean;
  checks: { at: string; via: string; result: string; n_rows: number | null }[];
  floor_usd: number;
}
export function tokenSheet(db: DB, mint: string, floorUsd: number): TokenSheet | null {
  const entries = (db.prepare(`SELECT no,seq,form,mint,pool,event_time,filed_at,late_by_s,drafter,filing_hash,chain_check,text_rendered FROM filings WHERE mint=? ORDER BY seq`).all(mint) as FilingRow[]) ?? [];
  const tok = db.prepare(`SELECT * FROM tokens WHERE mint=?`).get(mint) as Json | undefined;
  if (!entries.length && !tok) return null;
  let name: string | null = null;
  let pool: string | null = tok?.pool ?? null;
  let dex: string | null = null;
  const open = entries.find((e) => e.form === 'OPEN-0');
  const seed = open ?? entries[0];
  if (seed) {
    const facts = JSON.parse((db.prepare(`SELECT facts_json FROM filings WHERE no=?`).get(seed.no) as { facts_json: string }).facts_json) as Fact[];
    name = facts.find((f) => f.id === 'token')?.formatted ?? null;
    dex = facts.find((f) => f.id === 'dex')?.formatted ?? null;
    pool = pool ?? seed.pool;
  }
  const snap = db.prepare(`SELECT MAX(taken_at) t FROM snapshots WHERE kind='pools_multi'`).get() as { t: string | null };
  const checks = pool
    ? ((db.prepare(`SELECT at, via, result, n_rows FROM checks WHERE pool=? ORDER BY id DESC LIMIT 8`).all(pool) as Json[]) ?? [])
    : [];
  return {
    mint,
    name,
    pool,
    dex,
    entries,
    last_event_filing: [...entries].reverse().find((e) => isEventForm(e.form)) ?? null,
    last_snapshot_at: snap.t,
    admitted: !!tok?.tracked,
    checks,
    floor_usd: floorUsd,
  };
}

// ---------- withheld log ----------
export interface WithheldRow {
  id: number;
  mode: string;
  model: string | null;
  reason: string;
  word: string | null;
  at: string;
  key: string | null;
  context: string;
  subject_form: string | null;
  subject_mint: string | null;
}
export const REASON_TEXT: Record<string, string> = {
  DIGIT_IN_PROSE: 'The model typed a digit in prose. Every number must come from a stored call.',
  NUMBER_WORD: 'The model spelled out a number in words. The Clerk catches number words too.',
  OOV_WORD: 'The model used a word outside the Clerk’s vocabulary (possible injected text).',
  SCHEMA: 'The draft did not match the required JSON shape.',
  UNKNOWN_SLOT: 'The draft cited a fact slot that does not exist for this filing.',
  UNBOUND_FACT: 'A fact the draft cited could not be bound to a stored call.',
  CLAIM_MISMATCH: 'The draft said something the Clerk’s claim object does not say (direction, actor or modality).',
  UNANCHORED_SENTENCE: 'A sentence carried no fact slot, so it asserted something with no call behind it.',
};
export function withheldList(db: DB, o: { mode?: 'organic' | 'drill'; limit?: number; mint?: string } = {}): WithheldRow[] {
  const rows = db
    .prepare(`SELECT id, mode, model, reason, offending_word, created_at, template_json FROM drafts WHERE verdict='withheld' ${o.mode ? 'AND mode=?' : ''} ORDER BY id DESC LIMIT ?`)
    .all(...(o.mode ? [o.mode] : []), Math.min(o.limit ?? 100, 500)) as Json[];
  const out = rows.map((r) => {
    let t: Json = {};
    try {
      t = JSON.parse(r.template_json ?? '{}');
    } catch {
      /* keep empty */
    }
    const key: string | null = t.key ?? null;
    const [form, subject] = key ? [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)] : [null, null];
    return { id: r.id, mode: r.mode, model: r.model, reason: r.reason, word: r.offending_word, at: r.created_at, key, context: String(t.context ?? ''), subject_form: form, subject_mint: form === 'OPEN-0' ? subject : null } as WithheldRow;
  });
  return o.mint ? out.filter((w) => w.subject_mint === o.mint) : out;
}
export function withheldCounts(db: DB): { reason: string; n: number }[] {
  return db.prepare(`SELECT reason, COUNT(*) n FROM drafts WHERE verdict='withheld' AND mode='organic' GROUP BY reason ORDER BY n DESC`).all() as { reason: string; n: number }[];
}

// ---------- raw calls ----------
export function rawCall(db: DB, id: string): { meta: CallMeta; text: string } | null {
  const r = db.prepare(`SELECT id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_sha256,body_gz FROM calls WHERE id=?`).get(id) as Json | undefined;
  if (!r) return null;
  const text = gunzipSync(r.body_gz).toString('utf8');
  const { body_gz: _gz, params_json, ...rest } = r;
  void _gz;
  return { meta: { ...rest, params: JSON.parse(params_json) } as CallMeta, text };
}
/** Filings that cite a call (LIKE over facts_json — ids are unique ulids, so no false positives). */
export function citedBy(db: DB, callId: string, limit = 12): { no: string; form: string; filed_at: string }[] {
  if (!/^c_[0-9A-Z]{26}$/.test(callId)) return [];
  return db.prepare(`SELECT no, form, filed_at FROM filings WHERE facts_json LIKE ? ORDER BY seq DESC LIMIT ?`).all(`%"${callId}"%`, limit) as { no: string; form: string; filed_at: string }[];
}

// ---------- integrations ----------
export interface IntegrationsView {
  calls: (CallMeta & { path_short: string })[];
  families: { family: string; last_at: string | null; last_hour_calls: number; total: number; credits: number }[];
  credits_today: number;
  credits_month: number;
  by_source_24h: { source: string; n: number; credits: number }[];
  unfiled_checks: { at: string; pool: string; via: string; result: string; note: string | null }[];
  check_counts: { result: string; n: number }[];
}
const FAMILIES = ['megafilter', 'pools_multi', 'liquidity_events', 'token_info', 'top_holders', 'token_pools', 'pool_trades', 'wallet_balances', 'wallet_trades', 'wallet_transfers', 'dexes', 'key'];
export function integrationsView(db: DB, now = new Date()): IntegrationsView {
  const rows = db.prepare(`SELECT id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_sha256 FROM calls WHERE source IN ('coingecko','solana_rpc') ORDER BY id DESC LIMIT 50`).all() as Json[];
  const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
  const fam = db.prepare(`SELECT family, MAX(fetched_at) last_at, SUM(fetched_at >= ?) h, COUNT(*) total, COALESCE(SUM(credits),0) credits FROM calls WHERE source='coingecko' GROUP BY family`).all(hourAgo) as Json[];
  const byFam = new Map(fam.map((r) => [r.family, r]));
  const day = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const month = `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`;
  const cr = (since: string) => (db.prepare(`SELECT COALESCE(SUM(credits),0) n FROM calls WHERE source='coingecko' AND fetched_at >= ?`).get(since) as { n: number }).n;
  return {
    calls: rows.map((r) => ({ ...r, params: JSON.parse(r.params_json), path_short: String(r.path).replace('/onchain/networks/solana', '…').replace(/\/(pools|tokens)\/[1-9A-HJ-NP-Za-km-z]{32,44}/, '/$1/<addr>') })),
    families: FAMILIES.map((f) => ({ family: f, last_at: byFam.get(f)?.last_at ?? null, last_hour_calls: Number(byFam.get(f)?.h ?? 0), total: Number(byFam.get(f)?.total ?? 0), credits: Number(byFam.get(f)?.credits ?? 0) })),
    credits_today: cr(day),
    credits_month: cr(month),
    by_source_24h: db.prepare(`SELECT source, COUNT(*) n, COALESCE(SUM(credits),0) credits FROM calls WHERE fetched_at >= ? GROUP BY source`).all(new Date(now.getTime() - 86400_000).toISOString()) as Json[],
    unfiled_checks: db.prepare(`SELECT at, pool, via, result, note FROM checks WHERE result NOT IN ('events_found') ORDER BY id DESC LIMIT 20`).all() as Json[],
    check_counts: db.prepare(`SELECT result, COUNT(*) n FROM checks GROUP BY result ORDER BY n DESC`).all() as Json[],
  };
}

// ---------- verify bundle (what the browser recomputes) ----------
export function verifyBundle(db: DB, no: string): Json | null {
  const row = db.prepare(`SELECT * FROM filings WHERE no=?`).get(no) as Json | undefined;
  if (!row) return null;
  const t = JSON.parse(row.template_json) as { clerk_version: string; template: unknown; claim: unknown };
  const facts = JSON.parse(row.facts_json) as Fact[];
  const callIds = [...new Set(facts.map((f) => f.call_id).filter(Boolean) as string[])];
  const meta = callMeta(db, callIds);
  const anchor = anchorFor(db, row.seq);
  let leaves: { seq: number; no: string; filing_hash: string }[] = [];
  let memo_expected: string | null = null;
  if (anchor) {
    leaves = db.prepare(`SELECT seq, no, filing_hash FROM filings WHERE substr(filed_at,1,13)=? AND seq BETWEEN ? AND ? ORDER BY seq`).all(anchor.hour_utc, anchor.first_seq, anchor.last_seq) as typeof leaves;
    memo_expected = memoText({ kind: 'anchor', hourUtc: anchor.hour_utc, firstSeq: anchor.first_seq, lastSeq: anchor.last_seq, n: anchor.n_filings, rootHex: anchor.root_hex });
  }
  return {
    filing: {
      clerk_version: t.clerk_version, no: row.no, seq: row.seq, form: row.form, mint: row.mint, pool: row.pool, event_time: row.event_time,
      filed_at: row.filed_at, late_by_s: row.late_by_s, facts, template: t.template, claim: t.claim, drafter: row.drafter, chain_check: row.chain_check,
    },
    filing_hash: row.filing_hash,
    calls: callIds.map((id) => ({ id, body_sha256: meta.get(id)?.body_sha256 ?? null, source: meta.get(id)?.source ?? null, raw_url: `/api/v1/calls/${id}/raw` })),
    anchor: anchor ? { ...anchor, leaves, memo_expected } : null,
    hour_in_progress: !anchor ? nextSealIso(row.filed_at) : null,
    attribution: ATTRIBUTION,
  };
}

export const ATTRIBUTION = { text: 'Data by CoinGecko API', url: 'https://www.coingecko.com/en/api' };

/** The audit file the scripts write — used only when the live auditor has not run yet. */
export function readAuditFile(path = 'evidence/audit/numerals-docket.json'): { unbound: number; filings: number; problems: number } | null {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'));
    return { unbound: j.unbound_numeral_filings, filings: j.filings, problems: j.problems.length };
  } catch {
    return null;
  }
}

// ---------- Investigator note (rendered by the Clerk's page, never free model text) ----------
export interface InvestigatorNote {
  calls: { tool: string; call_id: string; path: string | null }[];
  model: string;
  tokens_in: number | null;
  tokens_out: number | null;
}
/** Joins filing → trigger (same mint + event time) → the Investigator's agent_run. Only tool names and call ids are shown. */
export function investigatorNote(db: DB, f: { form: string; mint: string; event_time: string | null }): InvestigatorNote | null {
  if (f.form !== 'LIQ-1' || !f.event_time) return null;
  // triggers store '…:46Z', filings '…:46.000Z' for the same instant: compare instants, not strings
  const want = Date.parse(f.event_time);
  const cands = db.prepare(`SELECT id, event_time FROM triggers WHERE form='LIQ-1' AND mint=? ORDER BY id`).all(f.mint) as { id: number; event_time: string }[];
  const t = cands.find((c) => Date.parse(c.event_time) === want);
  if (!t) return null;
  const r = db.prepare(`SELECT model, tool_calls_json, tokens_in, tokens_out FROM agent_runs WHERE role='investigator' AND trigger_id=? ORDER BY id LIMIT 1`).get(t.id) as Json | undefined;
  if (!r) return null;
  let tc: Json[] = [];
  try {
    tc = JSON.parse(r.tool_calls_json)?.tool_calls ?? [];
  } catch {
    /* none */
  }
  const calls = tc
    .filter((c) => c.call_id && c.name !== 'final_label')
    .map((c) => ({ tool: String(c.name), call_id: String(c.call_id), path: (db.prepare(`SELECT path FROM calls WHERE id=?`).get(c.call_id) as { path: string } | undefined)?.path ?? null }));
  return { calls, model: r.model, tokens_in: r.tokens_in ?? null, tokens_out: r.tokens_out ?? null };
}


// ---------- "my docket" (P1d): stored wallet views, receipts, the count-me tally ----------
export interface StoredHolding {
  mint: string; symbol: string | null; name: string | null; token_type: string; balance: string; value_usd: string | null; reserve_usd: string | null;
  index: number; status: string; pool: string | null; note: string | null; receipt: string | null;
}
export interface StoredWalletView {
  wallet: string; call_id: string; at: string; indexed_at: string | null; total_value_usd: string | null; n_tokens: number; counts: Record<string, number>; summary: string; holdings: StoredHolding[];
}
export function latestWalletView(db: DB, wallet: string): StoredWalletView | null {
  try {
    const r = db.prepare(`SELECT result_json FROM wallet_views WHERE wallet=? ORDER BY id DESC LIMIT 1`).get(wallet) as { result_json: string } | undefined;
    return r ? (JSON.parse(r.result_json) as StoredWalletView) : null;
  } catch {
    return null; // table not created yet (worker not restarted on P1d code): there is simply no stored view
  }
}
/** mints a wallet's feed follows: the held tokens that are on the record or were admitted by that connect */
export const walletMints = (v: StoredWalletView | null): string[] => (v ? v.holdings.filter((h) => h.status === 'on_record' || h.status === 'admitted_now').map((h) => h.mint) : []);

export interface ReceiptView {
  id: string; wallet: string; mint: string; pool: string; created_at: string; formula: string;
  wallet_call: CallMeta | null; pool_call: CallMeta | null; wallet_pointer: string; pool_pointer: string;
  held: string; reserve: string; ratio: string; held_fmt: string; reserve_fmt: string; ratio_fmt: string;
  /** recomputed from the two stored bodies now, by this server */
  recomputed: { held: string; reserve: string; ratio: string; ok: boolean } | null;
  symbol: string | null;
}
export function receiptView(db: DB, id: string): ReceiptView | null {
  let r: Record<string, string> | undefined;
  try {
    r = db.prepare(`SELECT * FROM receipts WHERE id=?`).get(id) as Record<string, string> | undefined;
  } catch {
    return null;
  }
  if (!r) return null;
  const meta = callMeta(db, [r.wallet_call_id!, r.pool_call_id!]);
  let recomputed: ReceiptView['recomputed'] = null;
  try {
    const held = sourcedFact(db, { id: 'held', type: 'cg', call_id: r.wallet_call_id!, pointer: r.wallet_pointer!, fmt: 'usd' });
    const reserve = sourcedFact(db, { id: 'reserve', type: 'cg', call_id: r.pool_call_id!, pointer: r.pool_pointer!, fmt: 'usd' });
    const ratio = derivedFact({ id: 'ratio', expr: 'pct_of', inputs: [held, reserve], fmt: 'pct_nz' });
    if (ratio) recomputed = { held: String(held.raw), reserve: String(reserve.raw), ratio: String(ratio.raw), ok: held.raw === r.held_raw && reserve.raw === r.reserve_raw && ratio.raw === r.ratio_raw };
  } catch {
    recomputed = null;
  }
  const wv = latestWalletView(db, r.wallet!);
  const sym = wv?.holdings.find((h) => h.mint === r.mint)?.symbol ?? null;
  return {
    id: r.id!, wallet: r.wallet!, mint: r.mint!, pool: r.pool!, created_at: r.created_at!, formula: r.formula!, wallet_call: meta.get(r.wallet_call_id!) ?? null, pool_call: meta.get(r.pool_call_id!) ?? null,
    wallet_pointer: r.wallet_pointer!, pool_pointer: r.pool_pointer!, held: r.held_raw!, reserve: r.reserve_raw!, ratio: r.ratio_raw!,
    held_fmt: format('usd', r.held_raw!), reserve_fmt: format('usd', r.reserve_raw!), ratio_fmt: format('pct_nz', r.ratio_raw!), recomputed, symbol: sym,
  };
}
export function countStatsRo(db: DB): { counted: number; seen: number } {
  try {
    const c = db.prepare(`SELECT COUNT(*) n FROM seen_wallets WHERE sig_verified=1`).get() as { n: number };
    const s = db.prepare(`SELECT COUNT(*) n FROM seen_wallets`).get() as { n: number };
    return { counted: c.n, seen: s.n };
  } catch {
    return { counted: 0, seen: 0 };
  }
}

// ---------- worker gaps (the ledger is not continuous; gaps are shown, never back-filled) ----------
export interface LedgerGap { from: string; to: string; seconds: number }
/** Every interval longer than `minS` between consecutive pool snapshots (the worker takes one every 60 s while it runs),
 *  plus an open gap at the end if the newest snapshot is older than `minS`. Read live from the ledger. */
export function ledgerGaps(db: DB, o: { minS?: number; now?: Date } = {}): { gaps: LedgerGap[]; snapshots: number; first: string | null; last: string | null; open: LedgerGap | null; total_s: number } {
  const minS = o.minS ?? 90;
  const rows = db.prepare(`SELECT taken_at FROM snapshots WHERE kind='pools_multi' AND taken_at IS NOT NULL ORDER BY taken_at`).all() as { taken_at: string }[];
  const gaps: LedgerGap[] = [];
  for (let i = 1; i < rows.length; i++) {
    const s = (Date.parse(rows[i]!.taken_at) - Date.parse(rows[i - 1]!.taken_at)) / 1000;
    if (s > minS) gaps.push({ from: rows[i - 1]!.taken_at, to: rows[i]!.taken_at, seconds: Math.round(s) });
  }
  const last = rows.at(-1)?.taken_at ?? null;
  const nowMs = (o.now ?? new Date()).getTime();
  const openS = last ? Math.round((nowMs - Date.parse(last)) / 1000) : 0;
  const open = last && openS > minS ? { from: last, to: new Date(nowMs).toISOString(), seconds: openS } : null;
  return { gaps, snapshots: rows.length, first: rows[0]?.taken_at ?? null, last, open, total_s: gaps.reduce((a, g) => a + g.seconds, 0) };
}

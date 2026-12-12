// The two LLM roles. W4: the model chooses WHERE to look; deterministic code decides WHAT is true.
//   Investigator (claude-sonnet-5-5): ≤ 6 allow-listed read-only calls in ≤ 45 s, arguments fenced to the
//     trigger, results projected (≤ 20 rows + call_id, never raw bodies); returns ONE closed-set label.
//   Drafter (claude-haiku-5-5): one context paragraph with {{fact:ID}} slots only — it is given fact ids and
//     labels, NEVER values or token text — and the Clerk gates every word of it.
import Anthropic from '@anthropic-ai/sdk';
import type { Cg, CallResult } from '../lib/cg.js';
import type { DB } from '../lib/db.js';
import { getTransaction } from '../lib/rpc.js';
import { SOLD_WINDOW_S } from './classify.js';
import { LABELS, type Claim, type Label } from './claims.js';
import type { Drafter, GateFail } from './clerk.js';
import type { Fact } from './facts.js';
import { NUMBER_WORDS } from './numwords.js';

export const INVESTIGATOR_MODEL = process.env.DOCKET_INVESTIGATOR_MODEL ?? 'claude-sonnet-5-5';
export const DRAFTER_MODEL = process.env.DOCKET_DRAFTER_MODEL ?? 'claude-haiku-5-5';
export const MAX_CALLS = 6;
export const WALL_MS = 45_000;

export function makeClient(): Anthropic | null {
  const k = process.env.ANTHROPIC_API_KEY;
  return k ? new Anthropic({ apiKey: k, maxRetries: 1, timeout: 30_000 }) : null;
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---------------- Drafter ----------------

const NUMWORD_LIST = [...NUMBER_WORDS].filter((w) => w.length > 2).join(', ');

export const DRAFTER_SYSTEM = `You are the Drafter for Docket, a public ledger that files verified onchain facts about Solana tokens.
You write ONE short context paragraph (two to four sentences) under a filing headline the Clerk has already written.
Your text is read by a token holder who wants to know what was observed, in plain English.

HARD RULES (a deterministic gate checks every character; any violation withholds your draft):
1. Every number, amount, price, percentage, time, address, signature or count MUST be a slot: {{fact:ID}} using only the ids listed in FACTS. You never see the values; do not guess them.
2. Outside slots, your text must contain NO digits of any script and NO number words. Banned words include: ${NUMWORD_LIST}. Avoid "one", "first", "second", "single", "half", "once" too — rephrase.
3. Describe only what was observed. No causes or motives (because, caused, due, likely, suggests), no safety or verdict words (safe, risk, rug, scam), no advice or prediction (buy, sell, should, will, could, may).
4. Direction must match the claim: if the claim direction is "removed", never say added/deposited; if "added", never say removed/withdrew/pulled. For an opening statement (observation "state"), describe the state only: no change verbs at all.
5. Do not name who did it (deployer, team, dev, insider, whale, owner) unless the claim label is not "unknown"; even then say only what the label states.
6. Token names are never written as words: refer to the token only through {{fact:token}}.
7. Slots already carry their own units ($, %, UTC, s): never add a unit or currency word next to a slot.
8. No disclaimers: never write what the filing does NOT claim (no "makes no claim about cause/intent/change"); the Clerk states the limits itself. Only describe what was observed.
9. Every sentence must contain at least one {{fact:ID}} slot: a sentence that cites no fact is withheld (reason UNANCHORED_SENTENCE).
Output ONLY a JSON object: {"context_template": "<your paragraph>"}`;

export function drafterUserMessage(claim: Claim, facts: Fact[], declared: string[], feedback: GateFail | null): string {
  const list = declared.map((id) => {
    const f = facts.find((x) => x.id === id);
    return { id, label: f?.label ?? (id === 'filed_at' ? 'filed at (clock)' : id === 'latency' ? 'seconds from block time to filing' : id), type: f?.type ?? (id === 'filed_at' ? 'clock' : 'count') };
  });
  const fb = feedback
    ? `\nYOUR PREVIOUS DRAFT WAS WITHHELD by the Clerk: reason ${feedback.reason}${feedback.word ? ` (offending word: "${feedback.word}")` : ''}. Write a new draft that fixes it.`
    : '';
  return `CLAIM: ${JSON.stringify(claim)}\nFACTS (ids and labels only — values are injected by the Clerk): ${JSON.stringify(list)}${fb}\nWrite the context paragraph now.`;
}

export function parseDraft(text: string): unknown {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    return (JSON.parse(m[0]) as Json).context_template ?? null;
  } catch {
    return null;
  }
}

export function makeDrafter(ai: Anthropic, db: DB, model = DRAFTER_MODEL, system = DRAFTER_SYSTEM): Drafter {
  return async ({ claim, facts, declared, feedback }) => {
    const started = new Date().toISOString();
    // haiku-5-5 thinks by default and spent the whole 500-token budget on it (P1b smoke: 3/3 SCHEMA): phrasing needs none
    const m = await ai.messages.create({ model, max_tokens: 600, thinking: { type: 'disabled' }, system, messages: [{ role: 'user', content: drafterUserMessage(claim, facts, declared, feedback) }] } as Anthropic.MessageCreateParamsNonStreaming);
    const text = m.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    db.prepare(`INSERT INTO agent_runs (trigger_id, role, model, tool_calls_json, tokens_in, tokens_out, cost_usd, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(
      null, 'drafter', m.model, null, m.usage.input_tokens, m.usage.output_tokens, null, started, new Date().toISOString(),
    );
    return { model: m.model, context: parseDraft(text) };
  };
}

// ---------------- Investigator ----------------

export interface TriggerCtx {
  pool: string;
  mint: string;
  kind: string;
  event_time: string;
  tx_hash: string | null;
  tx_from_address: string | null;
  volume_in_usd: string;
}

/** Follow-up window for wallet calls: from the event's minute to SOLD_WINDOW_S later (pre-registered in classify.ts); ISO minutes, set by code. */
export function followUpWindow(eventTime: string, nowMs: number = Date.now()): { from: string; to: string } {
  const t0 = Date.parse(eventTime);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
  // CoinGecko answers HTTP 400 "Invalid range: to/from cannot be in the future" — clamp `to` to the current minute
  // (the window is still inside the pre-registered SOLD_WINDOW_S; a recent event simply has less of it to look at yet)
  return { from: iso(Math.min(t0, nowMs)), to: iso(Math.min(t0 + SOLD_WINDOW_S * 1000 + 60_000, nowMs)) };
}

export const INVESTIGATOR_TOOLS: Anthropic.Tool[] = [
  { name: 'pool_liquidity_events', description: "Recent add/remove liquidity events for THIS trigger's pool (CoinGecko). Use to see whether liquidity was re-added soon after a removal.", input_schema: { type: 'object', properties: { pool: { type: 'string' }, kind: { type: 'string', enum: ['add', 'remove'] } }, required: ['pool'] } },
  { name: 'pool_trades', description: "Recent trades in THIS trigger's pool (CoinGecko), newest first.", input_schema: { type: 'object', properties: { pool: { type: 'string' } }, required: ['pool'] } },
  { name: 'top_holders', description: "Top holders of THIS trigger's token (CoinGecko, up to 40 rows). The Clerk only accepts a top-holder label against a list fetched BEFORE the event.", input_schema: { type: 'object', properties: { mint: { type: 'string' } }, required: ['mint'] } },
  { name: 'token_info', description: "Token info for THIS trigger's token: authorities, holder distribution (CoinGecko).", input_schema: { type: 'object', properties: { mint: { type: 'string' } }, required: ['mint'] } },
  { name: 'chain_tx', description: "Confirm THIS trigger's transaction signature on Solana mainnet (slot, block time, error flag).", input_schema: { type: 'object', properties: { signature: { type: 'string' } }, required: ['signature'] } },
  { name: 'wallet_trades', description: "Trades by THIS trigger's transaction sender in the token, from the event's block time forward (CoinGecko; the window is fixed by the system, not by you). Use it to see whether the sender sold the withdrawn token. Only trades already indexed when you call are visible.", input_schema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] } },
  { name: 'wallet_transfers', description: "Outgoing transfers of the token by THIS trigger's transaction sender, from the event's block time forward (CoinGecko; window fixed by the system). Context only: a transfer is not a label.", input_schema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] } },
  { name: 'final_label', description: 'Finish: return exactly one classification label from the closed set. The Clerk verifies it against stored calls and downgrades anything it cannot verify to unknown.', input_schema: { type: 'object', properties: { label: { type: 'string', enum: [...LABELS] }, hypothesis_trail: { type: 'array', items: { type: 'string', enum: [...LABELS] } } }, required: ['label'] } },
];

export const INVESTIGATOR_SYSTEM = `You are the Investigator for Docket. A liquidity event was detected on a Solana pool. You may make at most ${MAX_CALLS} read-only tool calls to decide which ONE label from this closed set is best supported:
- sender_in_top_holders: the event transaction's sender appears in the token's top-holder list
- readd_within_window: after a removal, an add of a similar size followed on the same pool within about two minutes
- sender_sold_within_window: the sender sold the withdrawn token soon after the event (use wallet_trades; it needs a stored trade row of the sender swapping the token away after the block time)
- unknown: nothing above is supported
Tool arguments are fenced to this trigger's pool, token and signature; anything else is rejected. Results are projections with a call_id.
You never write prose for the filing. Call final_label exactly once when done (include the labels you considered, in order, as hypothesis_trail).`;

/** Compact projection of a tool result (≤ 20 rows, call_id kept) — never the raw body. */
export function project(name: string, r: CallResult | { id: string; body: Json; ok: boolean; status: number }): Json {
  const b = r.body as Json;
  if (!r.ok) return { call_id: r.id, status: r.status, error: true };
  switch (name) {
    case 'pool_liquidity_events':
      // review r03: holder labels reach the model only as short letter-only text (no markup, digits or instructions-length strings)
      return { call_id: r.id, rows: (b?.data ?? []).slice(0, 20).map((d: Json) => ({ kind: d.attributes.kind, usd: Math.round(Number(d.attributes.volume_in_usd)), time: d.attributes.block_timestamp, from: d.attributes.tx_from_address })) };
    case 'pool_trades':
      return { call_id: r.id, rows: (b?.data ?? []).slice(0, 20).map((d: Json) => ({ kind: d.attributes.kind, usd: Math.round(Number(d.attributes.volume_in_usd)), time: d.attributes.block_timestamp, from: d.attributes.tx_from_address })) };
    case 'top_holders':
      return { call_id: r.id, rows: (b?.data?.attributes?.holders ?? []).slice(0, 20).map((h: Json) => ({ rank: h.rank, address: h.address, label: h.label == null ? null : String(h.label).replace(/[^\p{L}\p{Zs}._-]/gu, '').slice(0, 40), pct: h.percentage })) };
    case 'token_info': {
      const a = b?.data?.attributes ?? {};
      return { call_id: r.id, mint_authority: a.mint_authority, freeze_authority: a.freeze_authority, holders: a.holders?.count, top_10_pct: a.holders?.distribution_percentage?.top_10 };
    }
    case 'wallet_trades':
      return { call_id: r.id, rows: (b?.data ?? []).slice(0, 20).map((d: Json) => ({ kind: d.attributes.kind, from_token: String(d.attributes.from_token_address ?? '').slice(0, 6), usd: Math.round(Number(d.attributes.volume_in_usd)), time: d.attributes.block_timestamp })) };
    case 'wallet_transfers':
      return { call_id: r.id, rows: (b?.data ?? []).slice(0, 20).map((d: Json) => ({ direction: d.attributes.direction, time: d.attributes.block_timestamp, to: String(d.attributes.to_address ?? '').slice(0, 6) })) };
    case 'chain_tx':
      return { call_id: r.id, found: !!b?.result, slot: b?.result?.slot, blockTime: b?.result?.blockTime, err: b?.result?.meta?.err ?? null };
  }
  return { call_id: r.id };
}

export interface InvestigatorResult {
  label: Label;
  hypothesis_trail: Label[];
  call_ids: string[];
  tool_calls: { name: string; input: Json; call_id: string | null; rejected?: string }[];
  model: string;
  stop: 'final' | 'budget' | 'wall' | 'no_final' | 'error';
}

/** Validate a tool call's arguments against the trigger (agents.md §4 tool allow-list). */
export function fence(name: string, input: Json, t: TriggerCtx): string | null {
  switch (name) {
    case 'pool_liquidity_events':
    case 'pool_trades':
      return input?.pool === t.pool ? null : 'pool must be the trigger pool';
    case 'top_holders':
    case 'token_info':
      return input?.mint === t.mint ? null : 'mint must be the trigger token';
    case 'wallet_trades':
    case 'wallet_transfers':
      return t.tx_from_address && input?.address === t.tx_from_address ? null : 'address must be the trigger transaction sender';
    case 'chain_tx':
      return t.tx_hash && input?.signature === t.tx_hash ? null : 'signature must be the trigger transaction';
    case 'final_label':
      return null;
  }
  return 'tool not on the allow-list';
}

export async function investigate(ai: Anthropic, cg: Cg, db: DB, t: TriggerCtx, triggerId: number | null, model = INVESTIGATOR_MODEL): Promise<InvestigatorResult> {
  const started = new Date().toISOString();
  const deadline = Date.now() + WALL_MS;
  const out: InvestigatorResult = { label: 'unknown', hypothesis_trail: [], call_ids: [], tool_calls: [], model, stop: 'no_final' };
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: `TRIGGER: ${JSON.stringify({ pool: t.pool, mint: t.mint, kind: t.kind, event_time: t.event_time, signature: t.tx_hash, sender: t.tx_from_address, usd: Math.round(Number(t.volume_in_usd)) })}` },
  ];
  let tin = 0;
  let tout = 0;
  let calls = 0;
  try {
    for (let turn = 0; turn < MAX_CALLS + 2; turn++) {
      if (Date.now() > deadline) {
        out.stop = 'wall';
        break;
      }
      const m = await ai.messages.create({ model, max_tokens: 4000, system: INVESTIGATOR_SYSTEM, tools: INVESTIGATOR_TOOLS, tool_choice: { type: 'auto' }, messages });
      out.model = m.model;
      tin += m.usage.input_tokens;
      tout += m.usage.output_tokens;
      messages.push({ role: 'assistant', content: m.content });
      const uses = m.content.filter((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use');
      if (!uses.length) break;
      const results: Anthropic.ToolResultBlockParam[] = [];
      let done = false;
      for (const u of uses) {
        const input = u.input as Json;
        if (u.name === 'final_label') {
          out.label = (LABELS as readonly string[]).includes(input?.label) ? input.label : 'unknown';
          out.hypothesis_trail = Array.isArray(input?.hypothesis_trail) ? input.hypothesis_trail.filter((x: unknown) => (LABELS as readonly string[]).includes(x as string)) : [];
          out.tool_calls.push({ name: u.name, input: { label: out.label }, call_id: null });
          out.stop = 'final';
          done = true;
          results.push({ type: 'tool_result', tool_use_id: u.id, content: 'recorded' });
          continue;
        }
        const bad = fence(u.name, input, t);
        if (bad) {
          out.tool_calls.push({ name: u.name, input, call_id: null, rejected: bad });
          results.push({ type: 'tool_result', tool_use_id: u.id, content: `REJECTED: ${bad}`, is_error: true });
          continue;
        }
        if (calls >= MAX_CALLS || Date.now() > deadline) {
          out.stop = calls >= MAX_CALLS ? 'budget' : 'wall';
          results.push({ type: 'tool_result', tool_use_id: u.id, content: 'REJECTED: call budget or wall clock exhausted; call final_label now', is_error: true });
          continue;
        }
        calls++;
        let r: CallResult | { id: string; body: Json; ok: boolean; status: number };
        if (u.name === 'pool_liquidity_events') r = await cg.liquidityEvents(t.pool, { per_page: 50, ...(input.kind ? { kind: input.kind } : {}) });
        else if (u.name === 'pool_trades') r = await cg.poolTrades(t.pool, { per_page: 50 });
        else if (u.name === 'top_holders') r = await cg.topHolders(t.mint, { holders: '40' });
        else if (u.name === 'token_info') r = await cg.tokenInfo(t.mint);
        else if (u.name === 'wallet_trades') r = await cg.walletTrades(t.tx_from_address!, { token: t.mint, ...followUpWindow(t.event_time), per_page: 50 });
        else if (u.name === 'wallet_transfers') r = await cg.walletTransfers(t.tx_from_address!, { token: t.mint, direction: 'out', ...followUpWindow(t.event_time), per_page: 50 });
        else r = await getTransaction(db, t.tx_hash!, 5000);
        out.call_ids.push(r.id);
        out.tool_calls.push({ name: u.name, input, call_id: r.id });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(project(u.name, r)) });
      }
      messages.push({ role: 'user', content: results });
      if (done) break;
    }
  } catch (e) {
    out.stop = 'error';
    out.tool_calls.push({ name: 'error', input: String((e as Error).message).slice(0, 200), call_id: null });
  }
  db.prepare(`INSERT INTO agent_runs (trigger_id, role, model, tool_calls_json, tokens_in, tokens_out, cost_usd, started_at, ended_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    triggerId, 'investigator', out.model, JSON.stringify({ tool_calls: out.tool_calls, hypothesis_trail: out.hypothesis_trail, label: out.label, stop: out.stop }), tin, tout, null, started, new Date().toISOString(),
  );
  return out;
}

/** Fixed follow-up list (agents.md §2 fallback / the pre-registered baseline): chain_tx, the event list, top_holders. */
export async function baselineFollowUps(cg: Cg, db: DB, t: TriggerCtx): Promise<string[]> {
  const ids: string[] = [];
  if (t.tx_hash) ids.push((await getTransaction(db, t.tx_hash, 5000)).id);
  ids.push((await cg.liquidityEvents(t.pool, { per_page: 50 })).id);
  ids.push((await cg.topHolders(t.mint, { holders: '40' })).id);
  return ids;
}

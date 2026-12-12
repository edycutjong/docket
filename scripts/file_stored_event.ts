// Dev/eval helper: run the LIQ-1 path (Investigator → Clerk label check → Drafter → Clerk) on an event row
// that is already stored in a ledger DB. Usage: DOCKET_DB=<db> tsx scripts/file_stored_event.ts [event_id]
import { readFileSync } from 'node:fs';
import { Cg, loadApiKey } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';
import { investigate, makeClient, makeDrafter } from '../src/worker/agents.js';
import { verifyLabel } from '../src/worker/classify.js';
import { file } from '../src/worker/clerk.js';
import { buildLiq1, latestCall, snapshotsAround } from '../src/worker/forms.js';

const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const uni = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const db = openDb(process.env.DOCKET_DB!);
const cg = new Cg({ apiKey: loadApiKey(), db, dailyCap: forms.credits.worker_daily_cap });
const ai = makeClient();
const ev = (process.argv[2]
  ? db.prepare(`SELECT * FROM events_seen WHERE event_id=?`).get(process.argv[2])
  : db.prepare(`SELECT * FROM events_seen WHERE kind='remove' ORDER BY block_timestamp DESC LIMIT 1`).get()) as Record<string, any>;
const mint = uni.pools.find((p: any) => p.pool === ev.pool).base_mint;
const ctx = { pool: ev.pool, mint, kind: ev.kind, event_time: ev.block_timestamp, tx_hash: ev.tx_hash, tx_from_address: ev.tx_from_address, volume_in_usd: ev.volume_in_usd };
const inv = ai ? await investigate(ai, cg, db, ctx, null) : null;
console.log('investigator', JSON.stringify(inv && { label: inv.label, trail: inv.hypothesis_trail, stop: inv.stop, calls: inv.tool_calls.map((t) => t.name + (t.rejected ? '!REJ' : '')) }));
const v = verifyLabel(db, inv?.label ?? 'unknown', { pool: ev.pool, mint, kind: ev.kind, volume_in_usd: ev.volume_in_usd, block_timestamp: ev.block_timestamp, tx_from_address: ev.tx_from_address }, forms.readd);
console.log('verified', JSON.stringify(v));
const around = snapshotsAround(db, ev.pool, ev.block_timestamp, 5 * forms.cadence.snapshot_s);
const input = await buildLiq1(db, { pool: ev.pool, mint, event: { call_id: ev.call_id, index: ev.row_index }, before: around.before, after: around.after, nearest: around.nearest, tokenInfoCall: latestCall(db, 'token_info', `%/tokens/${mint}/info%`), verified: { label: v.label, proposed: v.proposed, evidence_call_id: v.evidence_call_id }, readd: forms.readd, investigatorCalls: inv?.call_ids ?? [], detected_at: ev.detected_at });
const r = await file(db, input, ai ? makeDrafter(ai, db) : null);
console.log(JSON.stringify({ no: r?.no, drafter: r?.drafter, withheld: r?.withheld }));
console.log(r?.text);

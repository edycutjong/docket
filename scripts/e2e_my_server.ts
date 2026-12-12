// E2E scaffold for the "my docket" browser test (assets/qa/my-e2e.mjs): a SCRATCH instance — temp DB, a stubbed CoinGecko client
// that replays the recorded wallet-balances body, the real ctl socket + the real web app on an ephemeral port. It never touches
// the live ledger, so the test wallet it counts never enters the real "outside wallets" tally. Prints "READY <url>" when up.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openDb, type DB } from '../src/lib/db.js';
import { createApp } from '../src/web/server.js';
import { claimFor } from '../src/worker/claims.js';
import { file, type FilingInput } from '../src/worker/clerk.js';
import { startCtl, type CtlDeps } from '../src/worker/ctl.js';
import { idFact, sourcedFact } from '../src/worker/facts.js';
import { tokenLabel } from '../src/worker/sanitize.js';

const fx = (n: string) => JSON.parse(readFileSync(`test/fixtures/recorded/${n}`, 'utf8')).body;
const FORMS = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const UNI = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const POOL = 'Gz3BB2mXZnLnQMxKRWj6eUYi9EyY8NyYEf8Fx5dGSe4B';
const TOWN = 'Hua2idSeCeFDRjergyvcpYB5ryx3P545gT4DWXbZQ6tH';
const put = (db: DB, id: string, body: unknown, family: string, path: string) => {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, path, '{}', 'coingecko', family, 1, 200, new Date().toISOString(), 1, gzipSync(text), createHash('sha256').update(text).digest('hex'));
};
const db = openDb(':memory:');
const EV = 'c_0000000000000000000000EVEN';
put(db, EV, { data: [{ attributes: { volume_in_usd: '13553.9', block_timestamp: '2026-12-11T20:04:23Z' } }] }, 'liquidity_events', `/onchain/networks/solana/pools/${POOL}/liquidity_events`);
const input: FilingInput = {
  form: 'LIQ-1', mint: TOWN, pool: POOL, event_time: '2026-12-11T20:04:23.000Z', detected_at: '2026-12-11T20:05:00.000Z', idem_key: 'LIQ-1|p|e1', claim: claimFor('LIQ-1', 'remove'),
  facts: [sourcedFact(db, { id: 'volume', type: 'cg', call_id: EV, pointer: '/data/0/attributes/volume_in_usd', fmt: 'usd', label: 'event value' }), tokenLabel('token', TOWN, null).fact, idFact('dex', 'pumpswap', 'text')],
  templateContext: 'The pool lost {{fact:volume}}. Filed {{fact:latency}} after the block time.', chainLine: '', chain_check: JSON.stringify({ status: 'match', call_id: EV }),
};
await file(db, input, null);
put(db, 'c_0000000000000000000000POOL', fx('pools_multi.json'), 'pools_multi', '/onchain/networks/solana/pools/multi/x');
db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES ('pools_multi','universe','c_0000000000000000000000POOL',?,'{}')`).run(new Date().toISOString());
const body = fx('wallet_balances-spike.json');
let n = 0;
const cg = {
  tokenPools: async () => ({ id: 'x', ok: false, status: 404, body: {} }) as never,
  walletBalances: async () => {
    const id = `c_${String(++n).padStart(26, '0').replace(/0/g, 'W')}`;
    put(db, id, body, 'wallet_balances', '/onchain/wallets/x/balances');
    return { id, ok: true, status: 200, body } as never;
  },
};
const sock = join(mkdtempSync(join(tmpdir(), 'docket-e2e-')), 'worker.sock');
const deps: CtlDeps = { db, cg: cg as never, cfg: FORMS.admission, isWatched: (m) => m === TOWN, addPool: () => {}, log: () => {} };
deps.wallet = { ...deps, cg: cg as never, poolForMint: (m) => (m === TOWN ? POOL : null), band: { min: 10_000, max: 5_000_000 } };
startCtl(sock, deps);
const app = createApp({ db: db as never, forms: FORMS, universe: UNI, noAudit: true, workerSocket: sock, publicDir: 'web/public' });
// the web handle is read-only in production; here it shares the scratch in-memory DB with the ctl (same process) — fine for a test scaffold
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
console.log(`READY http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);

// A throwaway web server over an IN-MEMORY fixture ledger, for CI (E2E + Lighthouse). It is labelled as a fixture on
// every run and never touches data/docket.db, CoinGecko, an LLM or Solana. The live product is https://docket.edycu.dev;
// this exists only so the browser tests have pages to load on a runner that has no ledger.
//   PORT=3199 npx tsx scripts/fixture_server.ts
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { openDb, type DB } from '../src/lib/db.js';
import { claimFor } from '../src/worker/claims.js';
import { file, type FilingInput } from '../src/worker/clerk.js';
import { idFact, sourcedFact } from '../src/worker/facts.js';
import { tokenLabel } from '../src/worker/sanitize.js';
import { createApp } from '../src/web/server.js';

const CALL = 'c_01FIXTUREFIXTUREFIXTUREFIX';
const MINT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

function store(db: DB, id: string, body: unknown) {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, '/onchain/networks/solana/pools/p/liquidity_events', '{"page":"1"}', 'coingecko', 'liquidity_events', 1, 200, new Date().toISOString(), 12, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
}

export async function fixtureDb(n = 3): Promise<DB> {
  const db = openDb(':memory:');
  store(db, CALL, { data: [{ attributes: { volume_in_usd: '13553.9', block_timestamp: '2026-12-11T20:04:23Z' } }] });
  for (let i = 0; i < n; i++) {
    const volume = sourcedFact(db, { id: 'volume', type: 'cg', call_id: CALL, pointer: '/data/0/attributes/volume_in_usd', fmt: 'usd', label: 'event value' });
    const input: FilingInput = {
      form: 'LIQ-1', mint: MINT, pool: 'p', event_time: '2026-12-11T20:04:23.000Z', detected_at: '2026-12-11T20:05:00.000Z', idem_key: `LIQ-1|p|fixture${i}`,
      claim: claimFor('LIQ-1', 'remove'), facts: [volume, tokenLabel('token', MINT, null).fact, idFact('dex', 'pumpswap', 'text')],
      templateContext: 'The pool lost {{fact:volume}}. Filed {{fact:latency}} after the block time.', chainLine: '', chain_check: JSON.stringify({ status: 'match', call_id: CALL }),
    };
    await file(db, input, null);
  }
  return db;
}

const isMain = process.argv[1] && /fixture_server\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const db = await fixtureDb();
  const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
  const { server } = createApp({ db, forms, universe: { pools: [{}, {}] }, noAudit: true, publicDir: 'web/public' });
  const port = Number(process.env.PORT ?? 3199);
  server.listen(port, '127.0.0.1', () => console.log(`FIXTURE ledger (in memory, 3 test filings) on http://127.0.0.1:${port}`));
}

// P1d probe: what do wallet_trades / wallet_transfers return for the recorded event's sender? (raw bodies → evidence/spike-p1d/)
import { mkdirSync, writeFileSync } from 'node:fs';
import { Cg, loadApiKey } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';
const SENDER = '4BihHHPZJsvs2L9MqdAXbJfY4GUfsLg3gGhyVcjK1ZaL';
const MINT = 'Hua2idSeCeFDRjergyvcpYB5ryx3P545gT4DWXbZQ6tH';
const db = openDb('data/probe-p1d.db');
const cg = new Cg({ apiKey: loadApiKey(), db, minGapMs: 500, dailyCap: 500 });
mkdirSync('evidence/spike-p1d', { recursive: true });
const t = await cg.walletTrades(SENDER, { token: MINT, from: '2026-12-11T20:04', to: '2026-12-11T20:19', per_page: 20 });
const x = await cg.walletTransfers(SENDER, { token: MINT, direction: 'out', from: '2026-12-11T20:04', to: '2026-12-11T20:19', per_page: 20 });
const t2 = await cg.walletTrades(SENDER, { per_page: 5 });
for (const [n, r] of [['wallet_trades-window', t], ['wallet_transfers-window', x], ['wallet_trades-latest', t2]] as const) {
  console.log(n, r.status, r.ok, JSON.stringify(r.body).slice(0, 700));
  writeFileSync(`evidence/spike-p1d/${n}.json`, JSON.stringify({ path: r.path, status: r.status, body: r.body }, null, 1));
}

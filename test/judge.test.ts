import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureDb } from '../scripts/fixture_server.js';
import type { DB } from '../src/lib/db.js';
import { ledgerGaps } from '../src/web/data.js';
import { createApp } from '../src/web/server.js';

let db: DB;
let base = '';
let close: () => void;
const snap = (at: string) => db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES ('pools_multi','all',NULL,?,'{}')`).run(at);

beforeAll(async () => {
  db = await fixtureDb(2);
  // cadence 60 s, then a 27-minute hole (a reboot), then 60 s again
  for (const t of ['2026-12-13T02:14:36Z', '2026-12-13T02:15:36Z', '2026-12-13T02:43:54Z', '2026-12-13T02:44:54Z']) snap(t);
  const app = createApp({ db, forms: JSON.parse(readFileSync('config/forms.json', 'utf8')), universe: { pools: [{}, {}] }, noAudit: true, publicDir: 'web/public', now: () => new Date('2026-12-13T02:45:30Z') });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = () => app.server.close();
});
afterAll(() => close?.());

describe('ledgerGaps', () => {
  it('reports a worker gap from the snapshot record and ignores normal 60 s cadence', () => {
    const g = ledgerGaps(db, { now: new Date('2026-12-13T02:45:30Z') });
    expect(g.gaps).toEqual([{ from: '2026-12-13T02:15:36Z', to: '2026-12-13T02:43:54Z', seconds: 1698 }]);
    expect(g.open).toBeNull();
    expect(g.snapshots).toBe(4);
  });
  it('an open gap is reported when the newest snapshot is stale (a stopped worker is never shown as running)', () => {
    const g = ledgerGaps(db, { now: new Date('2026-12-13T03:00:00Z') });
    expect(g.open?.seconds).toBe(906);
  });
});

describe('/judge', () => {
  it('answers 200 with no cookies, states the claim, the keyless command and the live gap', async () => {
    const r = await fetch(`${base}/judge`);
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toBeNull();
    const html = await r.text();
    expect(html).toContain('files a numbered report');
    expect(html).toContain('verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain');
    expect(html).toContain('data-live="filings">2<');
    expect(html).toContain('28 min');
    expect(html).toContain('Data by CoinGecko API');
    expect((html.match(/<h1[ >]/g) ?? []).length).toBe(1);
  });
  it('serves the standalone architecture page', async () => {
    const r = await fetch(`${base}/architecture.html`);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('The model writes. The Clerk decides. Solana remembers.');
  });
});

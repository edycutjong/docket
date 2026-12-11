// Pick the 50-pool universe with the PRE-REGISTERED megafilter filters (config/universe.json).
// Pure selection logic lives in src/lib/universe.ts (unit-tested); this script only fetches.
import { readFileSync, writeFileSync } from 'node:fs';
import { Cg, loadApiKey } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';
import { pickUniverse, type MegafilterPage } from '../src/lib/universe.js';

export async function fetchUniverse(cg: Cg) {
  const cfg = JSON.parse(readFileSync('config/universe.json', 'utf8'));
  const { pages, ...filters } = cfg.megafilter;
  const responses: { callId: string; page: number; body: MegafilterPage }[] = [];
  for (const page of pages as number[]) {
    const r = await cg.megafilter({ ...filters, page });
    if (!r.ok) throw new Error(`megafilter page ${page} → HTTP ${r.status}: ${r.rawText.slice(0, 300)}`);
    const body = r.body as MegafilterPage;
    responses.push({ callId: r.id, page, body });
    // stop as soon as the pre-registered size is reachable (no extra credits) or pages run dry
    if (!body.data.length || pickUniverse(responses, cfg).pools.length >= cfg.size) break;
  }
  return { cfg, responses, picked: pickUniverse(responses, cfg) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = openDb(process.env.DOCKET_DB ?? 'data/docket.db');
  const cg = new Cg({ apiKey: loadApiKey(), db });
  const { cfg, picked } = await fetchUniverse(cg);
  cfg.picked_at = new Date().toISOString();
  cfg.pools = picked.pools;
  cfg.skipped = picked.skipped;
  writeFileSync('config/universe.json', JSON.stringify(cfg, null, 2) + '\n');
  console.log(`picked ${picked.pools.length} pools; skipped ${picked.skipped.length}`);
}

// credit_report — Docket's OWN CoinGecko credit use, counted from the calls ledger (not the shared account-wide /key): per UTC day,
// per endpoint family, and against the caps (worker 23,000 − 2,000 interactive ring-fence; monthly sub-cap 160,000).
// Usage: tsx scripts/credit_report.ts [db] → evidence/bench/credits.json + one summary line
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { openDb } from '../src/lib/db.js';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.argv[2] ?? 'data/docket.db');
const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const all = (sql: string, ...p: unknown[]) => db.prepare(sql).all(...p) as Json[];
const byDay = all(`SELECT substr(fetched_at,1,10) day, SUM(credits) credits, COUNT(*) calls FROM calls WHERE source='coingecko' GROUP BY day ORDER BY day`);
const byFamily = all(`SELECT family, SUM(credits) credits, COUNT(*) calls, ROUND(AVG(latency_ms)) avg_latency_ms FROM calls WHERE source='coingecko' GROUP BY family ORDER BY credits DESC`);
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);
const used = (byDay.find((d) => d.day === today)?.credits as number | undefined) ?? 0;
const monthUsed = byDay.filter((d) => String(d.day).startsWith(month)).reduce((s, d) => s + d.credits, 0);
const failed = all(`SELECT status, COUNT(*) n FROM calls WHERE source='coingecko' AND status NOT BETWEEN 200 AND 299 GROUP BY status`);
const out = {
  measured_at: new Date().toISOString(),
  counted_from: 'the calls table (every CoinGecko call passes cg.fetch() and is stored with its credits)',
  caps: { worker_daily: forms.credits.worker_daily_cap - forms.credits.interactive_ringfence_daily, daily_total: forms.credits.worker_daily_cap, ringfence_interactive: forms.credits.interactive_ringfence_daily, monthly_sub_cap: 160000 },
  today: { utc_day: today, credits: used, share_of_daily_total: Number((used / forms.credits.worker_daily_cap).toFixed(3)) },
  month: { utc_month: month, credits: monthUsed, share_of_sub_cap: Number((monthUsed / 160000).toFixed(3)) },
  by_day: byDay, by_family: byFamily, non_2xx_calls: failed,
};
mkdirSync('evidence/bench', { recursive: true });
writeFileSync('evidence/bench/credits.json', JSON.stringify(out, null, 2));
console.log(`credit_report: today ${used} / ${forms.credits.worker_daily_cap} (${(out.today.share_of_daily_total * 100).toFixed(1)} %), month ${monthUsed} / 160000, families ${byFamily.map((f) => `${f.family}:${f.credits}`).join(' ')}`);

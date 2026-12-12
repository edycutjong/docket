// P1d: the offline proof bundle really detects tampering (it is the "no trust in Docket" path).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const BUNDLE = 'evidence/verify/DKT-2026-000087.bundle.json';
const run = (file: string) => spawnSync('./node_modules/.bin/tsx', ['scripts/verify_filing.ts', 'check', file], { encoding: 'utf8' });

describe('verify_filing check (offline)', () => {
  it('the shipped bundle of a real filing verifies', () => {
    const r = run(BUNDLE);
    expect(r.stdout).toMatch(/VERIFIED DKT-2026-000087/);
    expect(r.status).toBe(0);
  }, 30_000);
  it('a changed stored body, a changed figure and a changed leaf each make it fail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vf-'));
    const mutate = (name: string, f: (b: any) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const b = JSON.parse(readFileSync(BUNDLE, 'utf8'));
      f(b);
      const p = join(dir, name + '.json');
      writeFileSync(p, JSON.stringify(b));
      return run(p);
    };
    const body = mutate('body', (b) => { const id = Object.keys(b.bodies)[0]!; b.bodies[id].text = b.bodies[id].text.replace(/\d/, (d: string) => String((Number(d) + 1) % 10)); });
    expect(body.status).toBe(1);
    expect(body.stdout).toMatch(/FAIL bodies/);
    const fig = mutate('fig', (b) => { b.filing.facts.find((f: any) => f.pointer).raw = '999999'; }); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(fig.status).toBe(1);
    expect(fig.stdout).toMatch(/FAIL (pointers|filing_hash)/);
    const leaf = mutate('leaf', (b) => { b.anchor.leaves[0].filing_hash = '00'.repeat(32); });
    expect(leaf.status).toBe(1);
    expect(leaf.stdout).toMatch(/FAIL merkle_root/);
  }, 60_000);
});

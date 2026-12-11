import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { memoText, parseMemo } from '../src/lib/anchor.js';
import { EMPTY_ROOT, merkleProof, merkleRoot, verifyProof } from '../src/lib/merkle.js';

const fh = (s: string) => createHash('sha256').update(s).digest('hex');
const leaves = ['a', 'b', 'c', 'd', 'e'].map(fh);

describe('merkle', () => {
  it('empty tree root is sha256("") (heartbeat)', () => {
    expect(merkleRoot([])).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(EMPTY_ROOT).toBe(merkleRoot([]));
  });
  it('every leaf of an odd-sized tree proves against the root', () => {
    const root = merkleRoot(leaves);
    leaves.forEach((l, i) => expect(verifyProof(l, merkleProof(leaves, i), root)).toBe(true));
  });
  it('a tampered leaf or wrong position fails', () => {
    const root = merkleRoot(leaves);
    expect(verifyProof(fh('x'), merkleProof(leaves, 0), root)).toBe(false);
    expect(verifyProof(leaves[1]!, merkleProof(leaves, 0), root)).toBe(false);
  });
  it('odd node is carried, not duplicated: [a,b,c] and [a,b,c,c] have different roots', () => {
    expect(merkleRoot(leaves.slice(0, 3))).not.toBe(merkleRoot([...leaves.slice(0, 3), leaves[2]!]));
  });
  it('a single leaf is not its own root (domain separation)', () => {
    expect(merkleRoot([leaves[0]!])).not.toBe(leaves[0]);
  });
});

describe('memo', () => {
  it('round-trips anchor and heartbeat payloads', () => {
    const a = { kind: 'anchor' as const, hourUtc: '2026-12-12T03', firstSeq: 1, lastSeq: 7, n: 7, rootHex: merkleRoot(leaves) };
    const hb = { kind: 'heartbeat' as const, hourUtc: '2026-12-12T03', n: 0, rootHex: EMPTY_ROOT };
    expect(parseMemo(memoText(a))).toEqual(a);
    expect(parseMemo(memoText(hb))).toEqual(hb);
    expect(memoText(hb)).toBe(`docket:v1|hb|2026-12-12T03|n=0|${EMPTY_ROOT}`);
  });
  it('rejects foreign memos', () => {
    expect(parseMemo('hello')).toBeNull();
    expect(parseMemo('docket:v1|root|2026-12-12T03|n=1|xyz')).toBeNull();
  });
});

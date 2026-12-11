// Binary SHA-256 Merkle tree over filing hashes (leaves in seq order).
// Domain-separated (0x00 leaf / 0x01 node) and an odd node is carried up unpaired — never
// duplicated — so two different leaf lists can never share a root (the CVE-2012-2459 shape).
import { createHash } from 'node:crypto';

const h = (...parts: Buffer[]): Buffer => createHash('sha256').update(Buffer.concat(parts)).digest() as Buffer;
export const leafHash = (filingHashHex: string): Buffer => h(Buffer.from([0]), Buffer.from(filingHashHex, 'hex'));
const nodeHash = (l: Buffer, r: Buffer): Buffer => h(Buffer.from([1]), l, r);

/** Root of an EMPTY tree: sha256("") — used by the n=0 liveness heartbeat. */
export const EMPTY_ROOT = createHash('sha256').update('').digest('hex');

export function merkleRoot(filingHashesHex: string[]): string {
  if (!filingHashesHex.length) return EMPTY_ROOT;
  let level: Buffer[] = filingHashesHex.map(leafHash);
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i]!, level[i + 1]!) : level[i]!);
    level = next;
  }
  return level[0]!.toString('hex');
}

export type ProofStep = { side: 'L' | 'R'; hash: string };

export function merkleProof(filingHashesHex: string[], index: number): ProofStep[] {
  if (index < 0 || index >= filingHashesHex.length) throw new RangeError('leaf index out of range');
  const proof: ProofStep[] = [];
  let level: Buffer[] = filingHashesHex.map(leafHash);
  let i = index;
  while (level.length > 1) {
    const sib = i % 2 === 0 ? i + 1 : i - 1;
    if (sib < level.length) proof.push({ side: i % 2 === 0 ? 'R' : 'L', hash: level[sib]!.toString('hex') });
    const next: Buffer[] = [];
    for (let j = 0; j < level.length; j += 2) next.push(j + 1 < level.length ? nodeHash(level[j]!, level[j + 1]!) : level[j]!);
    level = next;
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(filingHashHex: string, proof: ProofStep[], rootHex: string): boolean {
  let acc: Buffer = leafHash(filingHashHex);
  for (const s of proof) acc = s.side === 'R' ? nodeHash(acc, Buffer.from(s.hash, 'hex')) : nodeHash(Buffer.from(s.hash, 'hex'), acc);
  return acc.toString('hex') === rootHex;
}

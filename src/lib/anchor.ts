// Anchorer — writes an hour's Merkle root into a Solana Memo. The keypair is the HUMAN's
// (~/.config/docket/anchor.json, funded by the human, Memo-only); Docket never creates, funds,
// airdrops or tops up a mainnet key. Missing key ⇒ ANCHOR=off and the product says "not anchored".
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { existsSync, readFileSync } from 'node:fs';

export const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
export const MEMO_PREFIX = 'docket:v1';

export interface AnchorPayload {
  kind: 'anchor' | 'heartbeat';
  hourUtc: string; // 2026-12-12T03
  firstSeq?: number;
  lastSeq?: number;
  n: number;
  rootHex: string;
}

/** Memo text — short, greppable, and parseable back by /verify. */
export function memoText(p: AnchorPayload): string {
  const range = p.kind === 'anchor' ? `|seq=${p.firstSeq}-${p.lastSeq}` : '';
  return `${MEMO_PREFIX}|${p.kind === 'heartbeat' ? 'hb' : 'root'}|${p.hourUtc}${range}|n=${p.n}|${p.rootHex}`;
}

export function parseMemo(text: string): AnchorPayload | null {
  const m = /^docket:v1\|(hb|root)\|(\d{4}-\d{2}-\d{2}T\d{2})(?:\|seq=(\d+)-(\d+))?\|n=(\d+)\|([0-9a-f]{64})$/.exec(text.trim());
  if (!m) return null;
  return {
    kind: m[1] === 'hb' ? 'heartbeat' : 'anchor',
    hourUtc: m[2]!,
    ...(m[3] ? { firstSeq: Number(m[3]), lastSeq: Number(m[4]) } : {}),
    n: Number(m[5]),
    rootHex: m[6]!,
  };
}

export async function loadKeypair(path: string): Promise<Keypair | null> {
  if (!existsSync(path)) return null;
  return await Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8'))));
}

export async function sendMemo(conn: Connection, payer: Keypair, text: string) {
  const ix = new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(text, 'utf8'),
  });
  const tx = new Transaction().add(ix);
  const sig = await sendAndConfirmTransaction(conn, tx, [payer], { commitment: 'confirmed' });
  const got = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  return { sig, slot: got?.slot != null ? Number(got.slot) : null, blockTime: got?.blockTime ? new Date(Number(got.blockTime) * 1000).toISOString() : null, fee: got?.meta?.fee != null ? Number(got.meta.fee) : null };
}

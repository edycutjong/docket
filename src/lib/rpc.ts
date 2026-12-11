// rpc.fetch — Solana JSON-RPC, separate from cg.fetch: the CoinGecko key is never sent here.
// Every response body is stored in `calls` with source = solana_rpc so a chain fact cites it.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { DB } from './db.js';
import { ulid } from './ids.js';

export const RPC_URL = process.env.SOLANA_RPC_URL ?? 'https://solana-rpc.publicnode.com';

export interface RpcResult {
  id: string;
  ok: boolean;
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  sha256: string;
  fetchedAt: string;
}

export async function rpcCall(db: DB | undefined, method: string, params: unknown[], timeoutMs = 5000): Promise<RpcResult> {
  const t0 = performance.now();
  let status = 0;
  let text: string;
  try {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    text = await res.text();
  } catch (e) {
    text = JSON.stringify({ error: { message: String((e as Error).message ?? e).slice(0, 200) } });
  }
  const fetchedAt = new Date().toISOString();
  const sha = createHash('sha256').update(text).digest('hex');
  const id = `c_${ulid()}`;
  db?.prepare(
    `INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, `${new URL(RPC_URL).host}#${method}`, JSON.stringify(params), 'solana_rpc', method, 0, status, fetchedAt, Math.round(performance.now() - t0), gzipSync(text), sha);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* stored as-is */
  }
  return { id, ok: status === 200 && !!body && !(body as { error?: unknown }).error, status, body, sha256: sha, fetchedAt };
}

/** getTransaction (jsonParsed, v0) for a signature. */
export const getTransaction = (db: DB | undefined, sig: string, timeoutMs = 5000) =>
  rpcCall(db, 'getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], timeoutMs);

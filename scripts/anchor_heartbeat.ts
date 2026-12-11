// Liveness heartbeat anchor (n=0): docket:v1|hb|<hour>|n=0|sha256("").
//   ANCHOR_CLUSTER=mainnet (default) — signs with the HUMAN's funded key ~/.config/docket/anchor.json
//                                       (missing ⇒ exit 2 "BLOCKED-HUMAN anchor"; never generated here)
//   ANCHOR_CLUSTER=localnet          — same, against a local solana-test-validator (CI-able code-path proof)
//   ANCHOR_CLUSTER=devnet            — a throwaway devnet key in data/ (gitignored), devnet airdrop;
//                                       output is LABELLED a devnet fixture and never shown as proof.
import { Connection, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { loadKeypair, memoText, sendMemo } from '../src/lib/anchor.js';
import { EMPTY_ROOT } from '../src/lib/merkle.js';

const cluster = (process.env.ANCHOR_CLUSTER ?? 'mainnet') as 'mainnet' | 'devnet' | 'localnet';
const rpc = cluster === 'mainnet' ? (process.env.SOLANA_RPC ?? 'https://solana-rpc.publicnode.com') : cluster === 'devnet' ? 'https://api.devnet.solana.com' : 'http://127.0.0.1:8899';
const conn = new Connection(rpc, 'confirmed');
mkdirSync('evidence/anchor', { recursive: true });

let payer;
if (cluster === 'mainnet') {
  const path = process.env.ANCHOR_KEYPAIR ?? `${homedir()}/.config/docket/anchor.json`;
  payer = await loadKeypair(path);
  if (!payer) {
    console.error(`BLOCKED-HUMAN anchor: no keypair at ${path} (HUMAN-TODO 7). ANCHOR=off.`);
    process.exit(2);
  }
} else {
  const path = `data/${cluster}-fixture-keypair.json`;
  if (!existsSync(path)) {
    const { Keypair } = await import('@solana/web3.js');
    const kp = await Keypair.generate();
    mkdirSync('data', { recursive: true });
    // v3 Keypair exposes secretKey for legacy compat
    writeFileSync(path, JSON.stringify(Array.from((kp as unknown as { secretKey: Uint8Array }).secretKey)));
  }
  payer = (await loadKeypair(path))!;
  const bal = await conn.getBalance(payer.publicKey);
  if (Number(bal) < 0.001 * LAMPORTS_PER_SOL) {
    const sig = await conn.requestAirdrop(payer.publicKey, 0.1 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, 'confirmed');
  }
}

const balanceBefore = Number(await conn.getBalance(payer.publicKey)) / LAMPORTS_PER_SOL;
const hourUtc = new Date().toISOString().slice(0, 13);
const text = memoText({ kind: 'heartbeat', hourUtc, n: 0, rootHex: EMPTY_ROOT });
const r = await sendMemo(conn, payer, text);
const back = await conn.getTransaction(r.sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
const logMemo = (back?.meta?.logMessages ?? []).find((l) => l.includes('docket:v1')) ?? null;
const solscan = cluster === 'localnet' ? '(local test validator — no explorer)' : `https://solscan.io/tx/${r.sig}${cluster === 'devnet' ? '?cluster=devnet' : ''}`;
const rec = { cluster, label: cluster === 'mainnet' ? 'mainnet' : `${cluster.toUpperCase()} FIXTURE — not the mainnet proof`, signer: payer.publicKey.toBase58(), memo: text, ...r, solscan, balance_before_sol: balanceBefore, memo_log_readback: logMemo ?? null, rpc, sent_at: new Date().toISOString() };
writeFileSync(`evidence/anchor/${cluster}-heartbeat-${hourUtc}.json`, JSON.stringify(rec, null, 2));
if (cluster === 'mainnet') {
  appendFileSync('docs/PROOF.md', `| ${r.blockTime ?? rec.sent_at} | heartbeat anchor (n=0, slot ${r.slot}) | \`${text}\` | [${r.sig.slice(0, 16)}…](${solscan}) |\n`);
}
console.log(JSON.stringify(rec));

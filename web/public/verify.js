// /verify — runs in the visitor's browser. The server only hands over stored bytes; every verdict is computed here.
import { diffSegments, filingHash, getPointer, memoFromTx, memoText, merkleRoot, sameValue, sha256Hex } from '/static/verify-lib.js';

const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const root = document.getElementById('vsteps');
const out = document.getElementById('vresult');
const diffBox = document.getElementById('vdiff');
const no = root.dataset.no;
document.querySelectorAll('.vstep__n').forEach((n) => (n.dataset.n = n.textContent));
const short = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : '—');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function step(id, state, detail = '') {
  const li = document.getElementById('vs-' + id);
  li.className = 'vstep vstep--' + state;
  const n = li.querySelector('.vstep__n');
  n.textContent = state === 'ok' ? '✓' : state === 'bad' ? '✕' : n.dataset.n;
  li.querySelector('.vstep__d').innerHTML = detail;
}
const verdict = (cls, text) => {
  out.className = 'vresult vresult--' + cls;
  out.textContent = text;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcGetTx(sig) {
  let last = null;
  for (const url of RPCS) {
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.result) return { url, j };
      last = new Error('transaction not found on ' + url);
    } catch (e) {
      last = e;
    }
  }
  throw last ?? new Error('no RPC answered');
}

async function main() {
  const failures = [];
  step('calls', 'run');
  const bundle = await (await fetch(`/api/v1/verify/${no}`, { cache: 'no-store' })).json();
  if (bundle.error) return step('calls', 'bad', 'This filing does not exist.');
  const f = bundle.filing;
  step('calls', 'ok', `${bundle.calls.length} stored responses cited by ${f.facts.length} facts · bundle from <code>/api/v1/verify/${esc(no)}</code>`);
  await sleep(120);

  // 2. body hashes
  step('bodies', 'run');
  const bodies = new Map();
  let bad = 0;
  for (const c of bundle.calls) {
    const buf = await (await fetch(c.raw_url, { cache: 'no-store' })).arrayBuffer();
    const got = await sha256Hex(new Uint8Array(buf));
    const text = new TextDecoder().decode(buf);
    bodies.set(c.id, text);
    const committed = f.facts.filter((x) => x.call_id === c.id).map((x) => x.body_sha256);
    if (got !== c.body_sha256 || committed.some((h) => h !== got)) {
      bad++;
      failures.push(`body ${c.id}: computed ${short(got)} ≠ ${short(committed.find((h) => h !== got) ?? c.body_sha256)}`);
    }
  }
  bad ? step('bodies', 'bad', `${bad} of ${bundle.calls.length} bodies differ from the hash the filing committed to`) : step('bodies', 'ok', `${bundle.calls.length} of ${bundle.calls.length} SHA-256 hashes recomputed here and equal to the ones inside the filing`);
  await sleep(120);

  // 3. pointers
  step('pointers', 'run');
  let n = 0;
  let wrong = 0;
  const parsed = new Map();
  for (const x of f.facts) {
    if (!x.call_id || !x.pointer) continue;
    if (!parsed.has(x.call_id)) parsed.set(x.call_id, JSON.parse(bodies.get(x.call_id)));
    n++;
    const stored = getPointer(parsed.get(x.call_id), x.pointer);
    if (!sameValue(stored, x.raw)) {
      wrong++;
      failures.push(`figure ${x.id}: ${x.pointer} reads ${JSON.stringify(stored)}, filing says ${JSON.stringify(x.raw)}`);
    }
  }
  const derived = f.facts.filter((x) => x.type === 'derived').length;
  wrong
    ? step('pointers', 'bad', `${wrong} of ${n} cited values do not match their stored response`)
    : step('pointers', 'ok', `${n} of ${n} cited values read out of their stored responses and equal to the filing${derived ? ` · ${derived} derived figure${derived === 1 ? ' is' : 's are'} not recomputed on this page (the ledger audit recomputes it)` : ''}`);
  await sleep(120);

  // 4. filing hash
  step('filing', 'run');
  const mine = await filingHash(f);
  if (mine !== bundle.filing_hash) {
    failures.push(`filing hash: computed ${short(mine)} ≠ stored ${short(bundle.filing_hash)}`);
    step('filing', 'bad', `computed <code>${mine}</code><br>stored&nbsp;&nbsp;&nbsp;<code>${bundle.filing_hash}</code>`);
  } else step('filing', 'ok', `<code>${mine}</code>`);
  await sleep(120);

  // 5. merkle
  const a = bundle.anchor;
  let computedRoot = null;
  step('merkle', 'run');
  if (!a) {
    step('merkle', 'pend', `The hour ${esc(bundle.hour_in_progress ?? '')} has not been sealed yet. Anchors post at the next hour boundary, never on demand — steps 1–4 stand on their own; reload after the seal.`);
    step('memo', 'pend', 'waiting for the anchor');
    step('match', 'pend', 'waiting for the anchor');
  } else {
    const leaves = a.leaves.map((l) => (l.seq === f.seq ? mine : l.filing_hash));
    computedRoot = await merkleRoot(leaves);
    const memoExpected = memoText({ ...a, root_hex: computedRoot });
    if (computedRoot !== a.root_hex) {
      failures.push(`merkle root: computed ${short(computedRoot)} ≠ sealed ${short(a.root_hex)}`);
      step('merkle', 'bad', `computed <code>${computedRoot}</code><br>sealed&nbsp;&nbsp;&nbsp;<code>${a.root_hex}</code>`);
    } else step('merkle', 'ok', `${leaves.length} leaves (this filing’s leaf from the hash computed in step 4; the other ${leaves.length - 1} are the stored hashes) → root <code>${computedRoot}</code>`);
    await sleep(120);

    // 6 + 7. memo on chain
    step('memo', 'run');
    if (!a.memo_sig || a.status !== 'confirmed') {
      step('memo', 'pend', `The root is sealed (status “${esc(a.status)}”) but its transaction has not been posted yet.`);
      step('match', 'pend', 'waiting for the transaction');
    } else {
      try {
        const { url, j } = await rpcGetTx(a.memo_sig);
        const onchain = memoFromTx(j);
        const keys = j.result.transaction.message.accountKeys ?? [];
        const signer = keys.find((k) => k.signer)?.pubkey ?? keys[0]?.pubkey;
        const when = j.result.blockTime ? new Date(j.result.blockTime * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '—';
        step('memo', onchain ? 'ok' : 'bad', onchain
          ? `fetched from <code>${esc(new URL(url).host)}</code> · signer <a href="https://solscan.io/account/${esc(signer)}" rel="noopener"><code>${esc(short(signer))}</code></a> · program <code>spl-memo</code> · slot ${j.result.slot} · ${esc(when)} · <a href="https://solscan.io/tx/${esc(a.memo_sig)}" rel="noopener">Solscan</a> (second source)`
          : 'the transaction carries no memo instruction');
        await sleep(120);
        step('match', 'run');
        const want = memoExpected;
        diffBox.hidden = false;
        const segs = (x, y) => diffSegments(x, y).map((s) => (s.bad ? `<span class="x">${esc(s.t)}</span>` : esc(s.t))).join('');
        const got = onchain ?? '';
        diffBox.innerHTML = `<b>memo on Solana (decoded in this browser)</b><span class="l">${segs(got, want)}</span><b>memo computed here from the recomputed root</b><span class="l">${segs(want, got)}</span>`;
        if (got === want) step('match', 'ok', `${new TextEncoder().encode(got).length} bytes, identical`);
        else {
          failures.push('memo on chain differs from the memo computed here');
          step('match', 'bad', 'the memo on chain is not the memo this record produces — differing characters are marked below');
        }
      } catch (e) {
        step('memo', 'bad', `could not fetch the transaction from a public RPC: ${esc(e.message)}. Solscan: <a href="https://solscan.io/tx/${esc(a.memo_sig)}" rel="noopener">open the transaction</a>`);
        step('match', 'pend', 'not compared — the transaction could not be fetched from here');
        failures.push('RPC unreachable (not a data mismatch)');
      }
    }
  }

  const mismatch = failures.filter((x) => !x.startsWith('RPC unreachable'));
  if (mismatch.length) verdict('bad', `Mismatch — ${mismatch.length} check${mismatch.length === 1 ? '' : 's'} failed: ${mismatch[0]}`);
  else if (!a) verdict('pend', 'Record intact so far. Its hour is not anchored yet — reload after the seal.');
  else if (failures.length) verdict('pend', 'Record intact; the on-chain memo could not be fetched from this network.');
  else verdict('ok', 'Record integrity verified in this browser: this filing is byte-identical to what the Solana memo committed to. It does not re-check CoinGecko’s numbers; the chips do that.');
}

main().catch((e) => verdict('bad', 'Verification could not run: ' + e.message));

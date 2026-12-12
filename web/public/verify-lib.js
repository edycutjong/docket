// verify-lib — the pure recomputation the /verify page runs in YOUR browser (and CI runs in Node against the same
// vector). No server call decides anything here: canonical JSON (RFC 8785 / JCS), SHA-256, the domain-separated Merkle
// tree and the memo format are all re-implemented from their two-sentence definitions.

const enc = new TextEncoder();

export function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function unhex(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export async function sha256Bytes(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
export async function sha256Hex(textOrBytes) {
  return hex(await crypto.subtle.digest('SHA-256', typeof textOrBytes === 'string' ? enc.encode(textOrBytes) : textOrBytes));
}

/** RFC 8785 (JCS) for the value types a filing holds: null, boolean, finite number, string, array, object. */
export function jcs(v) {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) throw new Error('JCS: non-finite number');
      return JSON.stringify(v); // ES2015 Number→string is the algorithm RFC 8785 §3.2.2.3 specifies
    case 'string':
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map(jcs).join(',') + ']';
      const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort(); // UTF-16 code-unit order
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}';
    }
    default:
      throw new Error('JCS: unsupported type ' + typeof v);
  }
}

/** The record the Clerk hashes (clerk.ts fileNow → rec). Key set and order do not matter: JCS sorts. */
export function filingRecord(f) {
  return {
    clerk_version: f.clerk_version, no: f.no, seq: f.seq, form: f.form, mint: f.mint, pool: f.pool, event_time: f.event_time,
    filed_at: f.filed_at, late_by_s: f.late_by_s, facts: f.facts, template: f.template, claim: f.claim, drafter: f.drafter, chain_check: f.chain_check,
  };
}
export const filingHash = (f) => sha256Hex(jcs(filingRecord(f)));

// ---- Merkle (merkle.ts): leaf = sha256(0x00 ‖ filingHash), node = sha256(0x01 ‖ L ‖ R), odd node carried up unpaired ----
const cat = (...p) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) (out.set(x, o), (o += x.length));
  return out;
};
export const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
export async function merkleRoot(hashesHex) {
  if (!hashesHex.length) return EMPTY_ROOT;
  let level = await Promise.all(hashesHex.map((h) => sha256Bytes(cat(Uint8Array.of(0), unhex(h)))));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? await sha256Bytes(cat(Uint8Array.of(1), level[i], level[i + 1])) : level[i]);
    level = next;
  }
  return hex(level[0]);
}

export function memoText(a) {
  return `docket:v1|root|${a.hour_utc}|seq=${a.first_seq}-${a.last_seq}|n=${a.n_filings}|${a.root_hex}`;
}

// ---- JSON pointer (RFC 6901) ----
export function getPointer(body, pointer) {
  if (pointer === '') return body;
  let cur = body;
  for (const raw of pointer.split('/').slice(1)) {
    const k = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur === null || typeof cur !== 'object' || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}
/** Does the stored value equal the figure the filing recorded? (raw is the stringified source value; numbers compare as numbers.) */
export function sameValue(stored, raw) {
  if (stored === null) return raw === null;
  if (stored === undefined) return false;
  if (typeof stored === 'number' && raw !== null && /^-?\d/.test(raw)) return Number(raw) === stored;
  return String(stored) === raw;
}

/** First-difference helper for the byte-diff panel. Returns segments [{t, bad}] for `a` against `b`. */
export function diffSegments(a, b) {
  const segs = [];
  let cur = null;
  for (let i = 0; i < a.length; i++) {
    const bad = a[i] !== b[i];
    if (cur && cur.bad === bad) cur.t += a[i];
    else segs.push((cur = { t: a[i], bad }));
  }
  return segs;
}

/** Pull the memo string out of a jsonParsed getTransaction result. */
export function memoFromTx(tx) {
  const ins = tx?.result?.transaction?.message?.instructions ?? [];
  const m = ins.find((i) => i.program === 'spl-memo' || i.programId === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
  if (!m) return null;
  return typeof m.parsed === 'string' ? m.parsed : null;
}

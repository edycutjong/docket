// Deterministic formatters. All `$`, `%`, thousands separators and units come from HERE (a slot's
// formatter), never from literal text. Rounding is half-up on the DECIMAL STRING CoinGecko returned
// (no binary-float drift), so /verify and audit_numerals recompute the same characters anywhere.

/** Normalise a decimal string ("1.5e-7", "13553.90", "-0.2") to plain [-]int.frac form. */
export function plainDecimal(input: string | number): string {
  let s = typeof input === 'number' ? numberToPlain(input) : input.trim();
  if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) throw new Error(`not a decimal: ${s}`);
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  let [mant, expS] = s.split(/[eE]/) as [string, string | undefined];
  let [ip, fp = ''] = mant.split('.') as [string, string | undefined];
  let exp = expS ? Number(expS) : 0;
  let digits = ip + fp;
  let point = ip.length + exp;
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits;
    point = 1;
  } else if (point > digits.length) digits = digits + '0'.repeat(point - digits.length);
  let i = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  let f = digits.slice(point).replace(/0+$/, '');
  const out = f ? `${i}.${f}` : i;
  return neg && /[1-9]/.test(out) ? `-${out}` : out;
}

function numberToPlain(n: number): string {
  if (!Number.isFinite(n)) throw new Error('non-finite number');
  // 17 significant digits round-trips any double; plainDecimal then strips the exponent
  return n.toPrecision(17);
}

/** Round a plain decimal string half-up (away from zero) to `places` decimals. */
export function roundHalfUp(input: string | number, places: number): string {
  const s = plainDecimal(input);
  const neg = s.startsWith('-');
  const abs = neg ? s.slice(1) : s;
  const [ip, fp = ''] = abs.split('.') as [string, string | undefined];
  if (fp.length <= places) {
    const r = places ? `${ip}.${fp.padEnd(places, '0')}` : ip;
    return neg && /[1-9]/.test(r) ? `-${r}` : r;
  }
  const keep = ip + fp.slice(0, places);
  const up = Number(fp[places]) >= 5;
  let digits = BigInt(keep) + (up ? 1n : 0n);
  let ds = digits.toString().padStart(places + 1, '0');
  const r = places ? `${ds.slice(0, ds.length - places)}.${ds.slice(ds.length - places)}` : ds;
  return neg && /[1-9]/.test(r) ? `-${r}` : r;
}

/** Significant-figure rounding (half-up) for tiny prices. */
export function roundSig(input: string | number, sig: number): string {
  const s = plainDecimal(input);
  const abs = s.replace('-', '');
  if (!/[1-9]/.test(abs)) return '0';
  const [ip, fp = ''] = abs.split('.') as [string, string | undefined];
  if (ip !== '0') {
    const places = Math.max(0, sig - ip.length);
    return roundHalfUp(s, places);
  }
  const lead = fp.match(/^0*/)![0].length;
  return roundHalfUp(s, lead + sig);
}

export const group = (intStr: string): string => intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function withSep(dec: string): string {
  const neg = dec.startsWith('-');
  const [ip, fp] = (neg ? dec.slice(1) : dec).split('.') as [string, string | undefined];
  return `${neg ? '-' : ''}${group(ip)}${fp ? `.${fp}` : ''}`;
}

export type Fmt = 'usd' | 'usd_price' | 'pct' | 'pct_nz' | 'pct_points' | 'int' | 'amount' | 'utc' | 'seconds' | 'authority' | 'text' | 'id' | 'mint_short' | 'sig_short';

/** USD amount: ≥ $1 → whole dollars with separators; < $1 → 4 significant figures. */
export function fmtUsd(raw: string | number): string {
  const s = plainDecimal(raw);
  const abs = s.replace('-', '');
  if (Number(abs) >= 1) return `$${withSep(roundHalfUp(s, 0))}`;
  return `$${roundSig(s, 4)}`;
}

/** Format a typed fact value. Every digit that reaches a filing goes through here. */
export function format(fmt: Fmt, raw: unknown): string {
  switch (fmt) {
    case 'usd':
      return fmtUsd(raw as string);
    case 'usd_price':
      return `$${roundSig(raw as string, 4)}`;
    case 'pct':
      return `${roundHalfUp(raw as string, 1)}%`;
    case 'pct_nz': {
      // review r03 (P1-8): a nonzero share that rounds to 0.0% reads as "none" — it renders "under 0.1%" instead.
      // A new format id (not a change to 'pct') so every filing already on the ledger re-verifies byte-for-byte.
      const r = roundHalfUp(raw as string, 1);
      const s = plainDecimal(raw as string);
      return !s.startsWith('-') && /[1-9]/.test(s) && Number(r) === 0 ? 'under 0.1%' : `${r}%`;
    }
    case 'pct_points':
      return `${roundHalfUp(raw as string, 1)} pp`;
    case 'int':
      return withSep(roundHalfUp(raw as string, 0));
    case 'amount': {
      const s = plainDecimal(raw as string);
      return Number(s.replace('-', '')) >= 1000 ? withSep(roundHalfUp(s, 0)) : withSep(roundSig(s, 4));
    }
    case 'seconds':
      return `${roundHalfUp(raw as string, 0)} s`;
    case 'utc': {
      // ISO string, or an epoch as a string/number: 9–11 digits = seconds (Solana blockTime), 12–14 = ms
      const r = String(raw);
      const d = /^\d{9,11}$/.test(r) ? new Date(Number(r) * 1000) : /^\d{12,14}$/.test(r) ? new Date(Number(r)) : new Date(r);
      if (Number.isNaN(d.getTime())) throw new Error(`bad time ${String(raw)}`);
      return `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
    }
    case 'authority':
      // CoinGecko returns "no" (none set) or null (not reported); any other value = an address is set
      return raw === 'no' ? 'none' : raw == null ? 'not reported' : 'set';
    case 'mint_short':
    case 'sig_short': {
      const s = String(raw);
      return s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
    }
    case 'text':
    case 'id':
      return String(raw);
  }
}

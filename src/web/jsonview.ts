// Pretty-printed JSON with the cited value marked. The raw-call viewer is how a judge checks a chip against its source.
import { esc } from './html.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Line {
  html: string;
  hit: boolean;
}

const unescapePtr = (s: string) => s.replace(/~1/g, '/').replace(/~0/g, '~');

function scalar(v: Json): string {
  if (typeof v === 'string') return `<span class="j-s">${esc(JSON.stringify(v))}</span>`;
  if (typeof v === 'number') return `<span class="j-n">${esc(String(v))}</span>`;
  return `<span class="j-k">${esc(String(v))}</span>`;
}

export function jsonLines(root: Json, pointer: string | null): { lines: Line[]; hitLine: number } {
  const target = pointer ? pointer.split('/').slice(1).map(unescapePtr) : null;
  const lines: Line[] = [];
  let hitLine = -1;
  const walk = (v: Json, path: string[], indent: number, key: string | null, comma: boolean, onPath: boolean) => {
    const pad = '  '.repeat(indent);
    const k = key !== null ? `<span class="j-key">${esc(JSON.stringify(key))}</span>: ` : '';
    const isHit = target !== null && path.length === target.length && path.every((p, i) => p === target[i]);
    const c = comma ? ',' : '';
    if (v !== null && typeof v === 'object') {
      const arr = Array.isArray(v);
      const entries: [string, Json][] = arr ? v.map((x: Json, i: number) => [String(i), x]) : Object.entries(v);
      if (!entries.length) {
        lines.push({ html: `${pad}${k}${arr ? '[]' : '{}'}${c}`, hit: false });
        return;
      }
      lines.push({ html: `${pad}${k}${arr ? '[' : '{'}`, hit: isHit });
      if (isHit && hitLine < 0) hitLine = lines.length - 1;
      entries.forEach(([ek, ev], i) => {
        const nextOn = onPath && target !== null && path.length < target.length && target[path.length] === ek;
        walk(ev, [...path, ek], indent + 1, arr ? null : ek, i < entries.length - 1, nextOn);
      });
      lines.push({ html: `${pad}${arr ? ']' : '}'}${c}`, hit: false });
      return;
    }
    lines.push({ html: `${pad}${k}${scalar(v)}${c}`, hit: isHit });
    if (isHit && hitLine < 0) hitLine = lines.length - 1;
  };
  walk(root, [], 0, null, false, true);
  return { lines, hitLine };
}

/** HTML for a <pre>: the whole body when small, otherwise the head and a window around the cited value. */
export function renderJson(text: string, pointer: string | null, o: { full?: boolean; maxLines?: number; context?: number } = {}): { html: string; omitted: number; total: number; hitFound: boolean } {
  let root: Json;
  try {
    root = JSON.parse(text);
  } catch {
    return { html: esc(text.slice(0, 20000)), omitted: 0, total: 1, hitFound: false };
  }
  const { lines, hitLine } = jsonLines(root, pointer);
  const total = lines.length;
  const max = o.maxLines ?? 400;
  const ctx = o.context ?? 36;
  const keep = new Set<number>();
  if (o.full || total <= max) for (let i = 0; i < total; i++) keep.add(i);
  else {
    for (let i = 0; i < Math.min(total, 14); i++) keep.add(i);
    if (hitLine >= 0) for (let i = Math.max(0, hitLine - ctx); i <= Math.min(total - 1, hitLine + ctx); i++) keep.add(i);
    for (let i = Math.max(0, total - 6); i < total; i++) keep.add(i);
  }
  let out = '';
  let gap = 0;
  for (let i = 0; i < total; i++) {
    if (!keep.has(i)) {
      gap++;
      continue;
    }
    if (gap) {
      out += `<span class="j-gap">    … ${gap} lines not shown …</span>\n`;
      gap = 0;
    }
    const l = lines[i]!;
    out += l.hit ? `<mark id="hit">${l.html}</mark>\n` : `${l.html}\n`;
  }
  return { html: out, omitted: total - keep.size, total, hitFound: hitLine >= 0 };
}

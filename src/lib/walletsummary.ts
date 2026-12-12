// The one-line headline of a wallet view, computed from the holdings' statuses. Shared by the worker (when a view is stored)
// and the web page (at render time), so a stored view always reads with the current wording and the current counts.
export function walletSummary(statuses: string[]): { n: number; counts: Record<string, number>; text: string } {
  const counts: Record<string, number> = {};
  for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1;
  const n = statuses.length - (counts.native ?? 0); // native SOL is never a candidate and is not listed, so it is not counted either
  const rec = (counts.on_record ?? 0) + (counts.admitted_now ?? 0);
  const bits = [`${rec} of your ${n} token${n === 1 ? '' : 's'} ${rec === 1 ? 'is' : 'are'} on the record`];
  if (counts.admitted_now) bits.push(`${counts.admitted_now} admitted now`);
  if (counts.filed_once) bits.push(`${counts.filed_once} filed once and no longer watched`);
  const nopool = (counts.no_value ?? 0) + (counts.out_of_band ?? 0);
  if (nopool) bits.push(`${nopool} ${nopool === 1 ? 'has' : 'have'} no price or ${nopool === 1 ? 'sits' : 'sit'} outside the band the clerk watches`);
  const other = (counts.slots_full ?? 0) + (counts.limit ?? 0) + (counts.preview ?? 0) + (counts.error ?? 0);
  if (other) bits.push(`${other} could not be admitted`);
  return { n, counts, text: bits.join('; ') };
}

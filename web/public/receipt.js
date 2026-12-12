// /r/<id> — recompute the view receipt in this browser from the two stored CoinGecko bodies (served raw, hash-checkable on /c/<id>).
const $ = (s) => document.querySelector(s);
const btn = $('#rc-go');
const get = (o, ptr) => ptr.split('/').slice(1).reduce((x, k) => (x == null ? x : x[k.replace(/~1/g, '/').replace(/~0/g, '~')]), o);
if (btn) {
  btn.addEventListener('click', async () => {
    if (btn.getAttribute('aria-busy') === 'true') return;
    const out = $('#rc-out');
    btn.setAttribute('aria-busy', 'true'); // not `disabled`: a disabled button drops keyboard focus mid-task
    out.textContent = 'fetching the two stored bodies…';
    try {
      const [a, b] = await Promise.all([fetch(btn.dataset.heldUrl).then((r) => r.json()), fetch(btn.dataset.poolUrl).then((r) => r.json())]);
      const held = Number(get(a, btn.dataset.heldPtr));
      const reserve = Number(get(b, btn.dataset.poolPtr));
      const ratio = (held / reserve) * 100;
      const want = Number(btn.dataset.ratio);
      const same = Math.abs(ratio - want) <= Math.abs(want) * 1e-9;
      out.innerHTML = `<p class="${same ? 'ok' : 'err'}">${same ? '✓' : '✕'} held ${held} ÷ reserve ${reserve} × 100 = ${ratio} (receipt: ${want}) — ${same ? 'identical' : 'DIFFERS'}</p>`;
    } catch (e) {
      out.textContent = 'could not fetch the stored bodies: ' + e.message;
    } finally {
      btn.removeAttribute('aria-busy');
    }
  });
}

// Docket pitch deck controller. Served at /static/deck.js (the app's CSP forbids inline script).
// → / Space / PageDown: next (a slide with data-steps advances its steps first) · ← / PageUp: back · Home / End
// Esc: overview grid · P: presenter mode (notes in the bottom 20 %) · C: contrast debug · F: full screen · #N opens slide N
(() => {
  'use strict';
  const d = document, root = d.documentElement, body = d.body;
  root.classList.remove('nojs');
  const stage = d.getElementById('stage');
  const frames = Array.from(d.querySelectorAll('.frame'));
  const N = frames.length;
  const panel = d.getElementById('notes');
  let cur = 0;
  let step = null; // step of the frame on screen; null = final state (also what print, overview and no-JS show)

  frames.forEach((f, i) => {
    f.style.setProperty('--c', String(i % 4));
    f.style.setProperty('--r', String(Math.floor(i / 4)));
    f.addEventListener('click', (e) => {
      if (!body.classList.contains('ov')) return;
      e.preventDefault();
      overview(false);
      go(i);
    });
  });

  function fit() {
    // documentElement.clientWidth/Height, not innerWidth: a 1920 px stage makes mobile browsers zoom out and innerWidth lies
    const w = root.clientWidth;
    const full = root.clientHeight;
    const h = body.classList.contains('pres') ? full * 0.8 : full;
    const s = Math.min(w / 1920, h / 1080);
    stage.style.setProperty('--s', String(s));
    stage.style.top = (h / 2) + 'px';
  }

  const maxSteps = (i) => parseInt(frames[i].dataset.steps || '0', 10) || 0;

  function paintStep() {
    frames.forEach((f, i) => {
      if (i === cur && step !== null) f.dataset.step = String(step);
      else delete f.dataset.step;
    });
  }

  function notes() {
    if (!body.classList.contains('pres')) return;
    const f = frames[cur];
    const a = f.querySelector('.speaker-notes');
    const nx = frames[cur + 1];
    const title = (el) => (el ? (el.querySelector('h1, h2')?.textContent || '').replace(/\s+/g, ' ').trim() : 'end');
    const ms = maxSteps(cur);
    const stepTxt = ms ? ` · step ${step === null ? ms : step} of ${ms}` : '';
    panel.innerHTML = '';
    const h = d.createElement('h4');
    const l = d.createElement('span'); l.textContent = `Slide ${cur + 1} of ${N}${stepTxt}`;
    const r = d.createElement('span'); r.textContent = `next: ${title(nx)}`;
    h.append(l, r);
    panel.append(h);
    if (a) a.querySelectorAll('p').forEach((p) => { const q = d.createElement('p'); q.textContent = p.textContent; panel.append(q); });
  }

  function go(i, opts = {}) {
    i = Math.max(0, Math.min(N - 1, i));
    cur = i;
    const ms = maxSteps(i);
    step = ms && !opts.back && !opts.final ? 0 : null;
    frames.forEach((f, k) => {
      const on = k === cur;
      f.classList.toggle('on', on);
      f.setAttribute('aria-hidden', on || body.classList.contains('ov') ? 'false' : 'true');
      if ('inert' in f) f.inert = !on && !body.classList.contains('ov');
    });
    paintStep();
    const want = '#' + (cur + 1);
    if (location.hash !== want) history.replaceState(null, '', want);
    notes();
  }

  function next() {
    if (body.classList.contains('ov')) return go(cur + 1, { final: true });
    if (step !== null) {
      step += 1;
      if (step >= maxSteps(cur)) step = null;
      paintStep(); notes();
      return;
    }
    if (cur < N - 1) go(cur + 1);
  }

  function prev() {
    if (body.classList.contains('ov')) return go(cur - 1, { final: true });
    if (step !== null && step > 0) { step -= 1; paintStep(); notes(); return; }
    if (cur > 0) go(cur - 1, { back: true });
  }

  function overview(on) {
    const want = on === undefined ? !body.classList.contains('ov') : on;
    body.classList.toggle('ov', want);
    if (want) { step = null; paintStep(); }
    frames.forEach((f, k) => {
      const vis = want || k === cur;
      f.setAttribute('aria-hidden', vis ? 'false' : 'true');
      if ('inert' in f) f.inert = !vis;
    });
  }

  function presenter() {
    body.classList.toggle('pres');
    fit(); notes();
    if (!body.classList.contains('pres')) { body.classList.remove('idle'); panel.innerHTML = ''; }
  }

  let idleT = 0;
  function wake() {
    body.classList.remove('idle');
    body.classList.add('awake'); // the on-screen controls show while the pointer moves
    clearTimeout(idleT);
    idleT = setTimeout(() => {
      body.classList.remove('awake');
      if (body.classList.contains('pres')) body.classList.add('idle'); // presenter: cursor hides after 2 s idle
    }, 2000);
  }

  d.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ' || (k === 'Enter' && !body.classList.contains('ov'))) { e.preventDefault(); next(); }
    else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); prev(); }
    else if (k === 'Home') { e.preventDefault(); go(0); }
    else if (k === 'End') { e.preventDefault(); go(N - 1, { final: true }); }
    else if (k === 'Escape') { e.preventDefault(); overview(); }
    else if (k === 'Enter' && body.classList.contains('ov')) { e.preventDefault(); overview(false); go(cur, { final: true }); }
    else if (k === 'p' || k === 'P') presenter();
    else if (k === 'c' || k === 'C') body.classList.toggle('debug-contrast'); // contrast debug: outline every text block
    else if (k === 'f' || k === 'F') { if (!d.fullscreenElement) root.requestFullscreen?.().catch(() => {}); else d.exitFullscreen?.(); }
  });

  d.getElementById('b-prev').addEventListener('click', prev);
  d.getElementById('b-next').addEventListener('click', next);
  d.getElementById('b-ov').addEventListener('click', () => overview());

  let tx = 0, ty = 0;
  d.addEventListener('touchstart', (e) => { const t = e.changedTouches[0]; tx = t.clientX; ty = t.clientY; }, { passive: true });
  d.addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    const dx = t.clientX - tx, dy = t.clientY - ty;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next : prev)();
  }, { passive: true });

  d.addEventListener('mousemove', wake, { passive: true });
  window.addEventListener('resize', fit);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);

  function fromHash() {
    const n = parseInt((location.hash || '').slice(1), 10);
    if (n >= 1 && n <= N && n - 1 !== cur) go(n - 1);
  }
  window.addEventListener('hashchange', fromHash);

  fit();
  const start = parseInt((location.hash || '').slice(1), 10);
  go(start >= 1 && start <= N ? start - 1 : 0, { force: true });
})();

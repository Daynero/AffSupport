// QA perf harness (S13). Paste into the console of /index.html?store=perf after the page loads.
// Needs no data file in the repo: load the data in the console (loadDemo('big') or an import from a local file).
// measure(label, fn, settleMs) → { p50, p95, max, over33, frames, actionMs, longTasks, longMax, longSum }.
window.sl = ms => new Promise(r => setTimeout(r, ms));
window.longtasks = [];
try { new PerformanceObserver(l => l.getEntries().forEach(e => window.longtasks.push(e.duration))).observe({ entryTypes: ['longtask'] }); } catch (e) { /* no longtask support */ }
window.measure = async (label, fn, settle = 1500) => {
  const d = []; let last = performance.now(), run = true;
  const loop = t => { d.push(t - last); last = t; if (run) requestAnimationFrame(loop); };
  window.longtasks.length = 0;
  requestAnimationFrame(t => { last = t; requestAnimationFrame(loop); });
  await sl(200); d.length = 0;
  const t0 = performance.now(); await fn(); const actionMs = performance.now() - t0;
  await sl(settle); run = false; await sl(50);
  const s = [...d].sort((a, b) => a - b), q = p => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0);
  const lt = window.longtasks.slice();
  return { label, frames: d.length, p50: +q(.5).toFixed(1), p95: +q(.95).toFixed(1), max: +Math.max(0, ...s).toFixed(1), over33: s.filter(x => x > 33).length, actionMs: +actionMs.toFixed(1), longTasks: lt.length, longMax: lt.length ? Math.round(Math.max(...lt)) : 0, longSum: Math.round(lt.reduce((a, b) => a + b, 0)) };
};
window.clickT = t => [...document.querySelectorAll('button,[role=radio]')].find(b => b.getBoundingClientRect().width > 0 && b.textContent.trim().startsWith(t))?.click();
window.archSw = () => [...document.querySelectorAll('label')].find(l => l.getBoundingClientRect().width > 0 && l.textContent.trim() === 'Архів').querySelector('input');
// Synthetic drag of an RK onto a BM (mouse): see «Метод: перетягування синтетичними подіями» in SCENARIOS.md.
window.dragRk = async (rkId, bmId) => {
  const m = window.__083app.map, cv = document.querySelector('canvas');
  const fr = m.locate({ kind: 'rk', id: rkId }); let tg = m.locate({ kind: 'bm', id: bmId });
  const ev = (t, x, y) => cv.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', bubbles: true, button: 0, buttons: t === 'pointerup' ? 0 : 1, isPrimary: true }));
  ev('pointerdown', fr.x, fr.y); await sl(60); let x = fr.x, y = fr.y;
  for (let i = 0; i < 300; i++) { tg = m.locate({ kind: 'bm', id: bmId }) || tg; const dx = tg.x - x, dy = tg.y - y, d = Math.hypot(dx, dy); if (d < 4) break; const s = Math.min(6, d); x += dx / d * s; y += dy / d * s; ev('pointermove', x, y); await sl(28); }
  await sl(600); ev('pointerup', x, y);
};

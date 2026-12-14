// Lector de subtítulos en directo de Teams Web.
// Se inyecta solo mientras se graba una pestaña de Teams. Únicamente LEE el
// DOM (no lo modifica) y manda cada frase con su autor y sus tiempos al
// documento offscreen de la extensión.
(() => {
  if (window.__tabscribeCaptions) return;
  window.__tabscribeCaptions = true;

  const cfg = window.__tabscribeCfg || {};
  const TEXT_SEL = cfg.textSelector || '[data-tid="closed-caption-text"]';
  const AUTHOR_SEL = cfg.authorSelector || '[data-tid="author"]';

  const entries = new WeakMap(); // elemento de texto -> entrada actual
  const dirty = new Map();
  const prefix = Math.random().toString(36).slice(2, 8);
  let seq = 0;
  let scheduled = false;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const norm = (s) => clean(s).toLowerCase();

  function authorFor(el) {
    let n = el;
    for (let i = 0; i < 8 && n; i++) {
      n = n.parentElement;
      const a = n?.querySelector?.(AUTHOR_SEL);
      if (a) return clean(a.textContent);
    }
    return '';
  }

  // Teams corrige la frase mientras la persona habla; si el principio cambia
  // del todo es que el nodo se ha reutilizado para otra frase.
  function sameUtterance(oldText, newText) {
    const a = norm(oldText);
    const b = norm(newText);
    const n = Math.min(a.length, b.length, 15);
    return n === 0 || a.slice(0, n) === b.slice(0, n) || b.includes(a.slice(0, Math.min(a.length, 25)));
  }

  function scan() {
    scheduled = false;
    const now = Date.now();
    for (const el of document.querySelectorAll(TEXT_SEL)) {
      const text = clean(el.textContent);
      if (!text) continue;
      const speaker = authorFor(el);
      let e = entries.get(el);
      if (e && (e.speaker !== speaker || !sameUtterance(e.text, text))) e = null;
      if (!e) {
        e = { id: `${prefix}-${++seq}`, speaker, text, firstSeen: now, lastSeen: now };
        entries.set(el, e);
        dirty.set(e.id, e);
      } else if (e.text !== text) {
        e.text = text;
        e.lastSeen = now;
        dirty.set(e.id, e);
      }
    }
  }

  function flush() {
    if (!dirty.size) return;
    const items = [...dirty.values()].map((e) => ({ ...e }));
    dirty.clear();
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'captions', items }).catch(() => {});
  }

  const observer = new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      setTimeout(scan, 300);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  const flushTimer = setInterval(flush, 1000);
  scan();

  chrome.runtime.onMessage.addListener(function onStop(msg) {
    if (msg?.type !== 'tabscribe-stop') return;
    scan();
    flush();
    observer.disconnect();
    clearInterval(flushTimer);
    chrome.runtime.onMessage.removeListener(onStop);
    window.__tabscribeCaptions = false;
  });
})();

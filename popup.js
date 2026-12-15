import { getSettings } from './lib/settings.js';
import { fmtClock } from './lib/util.js';
import { getExportDir } from './lib/fsdir.js';

const $ = (id) => document.getElementById(id);
const send = (type, extra = {}) => chrome.runtime.sendMessage({ target: 'background', type, ...extra });
let state = { recording: false };
let startWarnings = [];

function setError(msg) { $('error').textContent = msg || ''; }

function levelPct(level) {
  if (level == null) return 0;
  const db = 20 * Math.log10(level + 1e-6);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

function render() {
  const s = state;
  const btn = $('toggle');
  if (s.saving) { btn.textContent = 'Guardando…'; btn.disabled = true; }
  else if (s.recording) { btn.textContent = 'Detener y guardar'; btn.disabled = false; }
  else { btn.textContent = 'Grabar esta pestaña'; }
  $('state').textContent = s.recording ? '● Grabando' : 'Listo para grabar';
  $('state').className = s.recording ? 'error' : '';
  $('timer').textContent = fmtClock(s.elapsedMs || 0);
  $('title').textContent = s.recording ? s.title || '' : '';
  $('lvlTab').style.width = `${levelPct(s.levels?.tab)}%`;
  $('lvlMic').style.width = `${levelPct(s.levels?.mic)}%`;
  $('micMeter').style.opacity = s.recording && !s.micEnabled ? 0.35 : 1;
  $('useMic').disabled = !!s.recording;

  const counters = [];
  if (s.recording && s.screenshots != null) counters.push(`Capturas: ${s.screenshots}`);
  if (s.recording && s.isTeams) counters.push(`Subtítulos Teams: ${s.captions}`);
  $('counters').textContent = counters.join(' · ');
  $('capWarn').hidden = !(s.recording && s.isTeams && s.captions === 0 && s.elapsedMs > 60_000);

  const warnings = [...startWarnings];
  if (s.recording && s.micError) warnings.push(s.micError);
  if (warnings.length) setError(warnings.join(' '));
}

async function refresh() {
  try {
    state = (await send('status')) || { recording: false };
  } catch {
    state = { recording: false };
  }
  render();
}

async function toggle() {
  $('toggle').disabled = true;
  setError('');
  startWarnings = [];
  try {
    if (state.recording) {
      const r = await send('stop');
      if (!r?.ok) throw new Error(r?.error || 'No se pudo detener');
      window.close();
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No hay pestaña activa.');
    if (tab.url && /^(chrome|edge|about|chrome-extension|devtools):/.test(tab.url)) {
      throw new Error('Esta pestaña no se puede grabar (páginas internas del navegador).');
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const size = { width: tab.width, height: tab.height, dpr: window.devicePixelRatio || 1 };
    const r = await send('start', { streamId, tabId: tab.id, title: tab.title, url: tab.url, size });
    if (!r?.ok) throw new Error(r?.error || 'No se pudo iniciar la grabación');
    if (r.captionsError) startWarnings.push(r.captionsError);
  } catch (e) {
    setError(e.message);
  } finally {
    $('toggle').disabled = false;
    refresh();
  }
}

async function checkMic(st) {
  try {
    const p = await navigator.permissions.query({ name: 'microphone' });
    $('micWarn').hidden = !st.useMic || p.state === 'granted';
  } catch { /* sin Permissions API: lo veremos al grabar */ }
}

async function init() {
  const st = await getSettings();
  $('useMic').checked = st.useMic;
  $('useMic').onchange = async (e) => {
    await chrome.storage.local.set({ useMic: e.target.checked });
    checkMic(await getSettings());
  };
  $('toggle').onclick = toggle;
  const openOptions = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
  $('openOptions').onclick = openOptions;
  $('fixMic').onclick = openOptions;
  $('fixDir').onclick = openOptions;
  getExportDir().then((h) => { $('dirWarn').hidden = !!h; }).catch(() => {});
  $('openRecordings').onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: 'recordings.html' }); };
  checkMic(st);
  await refresh();
  setInterval(refresh, 300);
}

init();

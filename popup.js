import { getSettings } from './lib/settings.js';
import { fmtClock } from './lib/util.js';
import { getExportDir } from './lib/fsdir.js';
import { micPermission, openMicPermissionPage } from './lib/mic.js';

const $ = (id) => document.getElementById(id);
const send = (type, extra = {}) => chrome.runtime.sendMessage({ target: 'background', type, ...extra });
let state = { recording: false };
let startWarnings = [];
let useMic = true;
let micPerm = 'unknown';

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
  if (warnings.length) setError(warnings.join(' '));
  renderMicBanner();
}

function renderMicBanner() {
  const s = state;
  let show = false;
  let title = '';
  let text = '';
  if (s.recording && useMic && !s.micEnabled) {
    show = true;
    title = 'Grabando SIN tu micrófono';
    text = s.micError || 'Tu voz no está quedando en la grabación.';
  } else if (!s.recording && useMic && micPerm !== 'granted' && micPerm !== 'unknown') {
    show = true;
    title = micPerm === 'denied' ? 'El micrófono está bloqueado para TabScribe' : 'Tu micrófono no tiene permiso';
    text = 'Si grabas así, tu voz no quedará en la grabación.';
  }
  $('micBanner').hidden = !show;
  if (!show) return;
  $('micBannerTitle').textContent = title;
  $('micBannerText').textContent = text;
  $('micBannerBtn').textContent = micPerm === 'denied' ? 'Desbloquear el micrófono' : 'Conceder permiso de micrófono';
  $('micBannerBtn').hidden = micPerm === 'granted';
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

async function checkMic() {
  micPerm = await micPermission();
  renderMicBanner();
}

async function init() {
  const st = await getSettings();
  useMic = st.useMic;
  $('useMic').checked = st.useMic;
  $('useMic').onchange = async (e) => {
    useMic = e.target.checked;
    await chrome.storage.local.set({ useMic });
    renderMicBanner();
  };
  $('micBannerBtn').onclick = () => openMicPermissionPage();
  navigator.permissions?.query({ name: 'microphone' }).then((p) => { p.onchange = checkMic; }).catch(() => {});
  $('toggle').onclick = toggle;
  const openOptions = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
  $('openOptions').onclick = openOptions;
  $('fixDir').onclick = openOptions;
  getExportDir().then((h) => { $('dirWarn').hidden = !!h; }).catch(() => {});
  $('openRecordings').onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: 'recordings.html' }); };
  await checkMic();
  await refresh();
  setInterval(refresh, 300);
}

init();

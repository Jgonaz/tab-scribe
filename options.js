import { DEFAULTS, getSettings } from './lib/settings.js';
import { getExportDir, pickExportDir, clearExportDir, dirPermission } from './lib/fsdir.js';
import { openMicPermissionPage } from './lib/mic.js';

const $ = (id) => document.getElementById(id);
const TEXT_FIELDS = ['myName', 'captionTextSelector', 'captionAuthorSelector', 'folder', 'glossary'];
const NUM_FIELDS = ['screenshotIntervalSec', 'screenshotChangePct', 'screenshotMaxWidth', 'screenshotQuality'];
const CHECK_FIELDS = ['useMic', 'screenshots', 'teamsCaptions'];

function status(el, msg, cls = '') { $(el).textContent = msg; $(el).className = cls; }

async function refreshMic() {
  let state = 'prompt';
  try { state = (await navigator.permissions.query({ name: 'microphone' })).state; } catch {}
  status('micStatus',
    state === 'granted' ? 'Permiso concedido' : state === 'denied' ? 'Permiso denegado: cámbialo en la configuración del sitio de la extensión' : 'Sin permiso todavía',
    state === 'granted' ? 'ok' : 'error');
  if (state !== 'granted') return;
  const sel = $('micDeviceId');
  const current = (await getSettings()).micDeviceId;
  const devices = (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default');
  sel.length = 1;
  for (const d of devices) sel.add(new Option(d.label || `Micrófono ${sel.length}`, d.deviceId));
  sel.value = devices.some((d) => d.deviceId === current) ? current : '';
}

async function grantMic() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
  } catch (e) {
    status('micStatus', `No concedido (${e.name})`, 'error');
    if (e.name === 'NotAllowedError') openMicPermissionPage(); // explica cómo desbloquearlo
    return;
  }
  refreshMic();
}

function sanitizeFolder(v) {
  return v.replace(/[^\p{L}\p{N} ._/-]+/gu, '').replace(/\.\.+/g, '.').replace(/^[/ .]+|[/ .]+$/g, '') || DEFAULTS.folder;
}

async function save() {
  const values = { micDeviceId: $('micDeviceId').value };
  for (const f of TEXT_FIELDS) values[f] = $(f).value.trim() || DEFAULTS[f];
  for (const f of CHECK_FIELDS) values[f] = $(f).checked;
  for (const f of NUM_FIELDS) {
    const n = Number($(f).value);
    values[f] = Number.isFinite(n) ? n : DEFAULTS[f];
  }
  values.screenshotIntervalSec = Math.min(120, Math.max(1, Math.round(values.screenshotIntervalSec)));
  values.screenshotChangePct = Math.min(100, Math.max(0, values.screenshotChangePct));
  values.screenshotMaxWidth = Math.min(3840, Math.max(0, Math.round(values.screenshotMaxWidth)));
  values.screenshotQuality = Math.min(100, Math.max(50, Math.round(values.screenshotQuality)));
  values.folder = sanitizeFolder(values.folder);
  await chrome.storage.local.set(values);
  await init();
  status('saveStatus', 'Guardado', 'ok');
}

async function init() {
  const st = await getSettings();
  for (const f of [...TEXT_FIELDS, ...NUM_FIELDS]) $(f).value = st[f];
  for (const f of CHECK_FIELDS) $(f).checked = st[f];
  refreshMic();
}

async function refreshDir() {
  const handle = await getExportDir();
  $('clearDir').hidden = !handle;
  if (!handle) {
    status('dirStatus', 'Ninguna: se usan las descargas de Chrome', 'hint');
    return;
  }
  const perm = await dirPermission(handle).catch(() => 'denied');
  status('dirStatus', perm === 'granted' ? `«${handle.name}» (acceso concedido)` : `«${handle.name}» (Chrome pedirá confirmar el acceso al exportar)`, perm === 'granted' ? 'ok' : 'hint');
}

$('pickDir').onclick = async () => {
  try {
    await pickExportDir();
  } catch (e) {
    if (e.name !== 'AbortError') status('dirStatus', `No se pudo elegir la carpeta: ${e.message}`, 'error');
  }
  refreshDir();
};
$('clearDir').onclick = async () => { await clearExportDir(); refreshDir(); };
refreshDir();
$('grantMic').onclick = grantMic;
$('save').onclick = save;
init();

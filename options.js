import { DEFAULTS, getSettings } from './lib/settings.js';

const $ = (id) => document.getElementById(id);
const TEXT_FIELDS = ['myName', 'captionTextSelector', 'captionAuthorSelector', 'folder'];
const NUM_FIELDS = ['screenshotIntervalSec', 'screenshotChangePct'];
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

$('grantMic').onclick = grantMic;
$('save').onclick = save;
init();

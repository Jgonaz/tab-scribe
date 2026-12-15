import { getSettings, isTeamsUrl } from './lib/settings.js';

// El service worker orquesta: crea/cierra el documento offscreen (que es quien
// graba), inyecta el lector de subtítulos en Teams, pone el indicador REC y
// abre la página de la grabación para exportarla.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'background') return;
  handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Grabar el audio, el micrófono y capturas de la pestaña',
  });
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

const toOffscreen = (m) => chrome.runtime.sendMessage({ ...m, target: 'offscreen' });

async function injectTeamsCaptions(tabId, st) {
  // activeTab (concedido al pulsar el icono) basta: no hace falta permiso permanente sobre Teams.
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (cfg) => { window.__tabscribeCfg = cfg; },
    args: [{ textSelector: st.captionTextSelector, authorSelector: st.captionAuthorSelector }],
  });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content/teams-captions.js'] });
}

async function handle(msg) {
  switch (msg.type) {
    case 'start': {
      await ensureOffscreen();
      const st = await getSettings();
      const isTeams = isTeamsUrl(msg.url);
      const r = await toOffscreen({
        type: 'start',
        streamId: msg.streamId,
        size: msg.size,
        tabId: msg.tabId,
        title: msg.title,
        url: msg.url,
        isTeams,
        settings: st,
      });
      if (!r?.ok) {
        await closeOffscreen();
        return r;
      }
      await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
      await chrome.action.setBadgeText({ text: 'REC' });
      if (isTeams && st.teamsCaptions) {
        try {
          await injectTeamsCaptions(msg.tabId, st);
          r.captions = 'on';
        } catch (e) {
          r.captions = 'error';
          r.captionsError = `No se pudo leer los subtítulos de Teams: ${e.message}`;
        }
      }
      return r;
    }
    case 'stop': {
      if (!(await hasOffscreen())) return { ok: false, error: 'No hay ninguna grabación en curso.' };
      const r = await toOffscreen({ type: 'stop' });
      if (r?.ok) await finish(r.id, r.tabId);
      return r;
    }
    case 'stopped': // parada automática (p. ej. se cerró la pestaña grabada)
      await finish(msg.id, msg.tabId);
      return { ok: true };
    case 'status': {
      if (!(await hasOffscreen())) return { ok: true, recording: false };
      return toOffscreen({ type: 'status' });
    }
    default:
      return { ok: false, error: `Mensaje desconocido: ${msg.type}` };
  }
}

async function finish(id, tabId) {
  await chrome.action.setBadgeText({ text: '' });
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'tabscribe-stop' }).catch(() => {});
  await closeOffscreen();
  await chrome.tabs.create({ url: chrome.runtime.getURL(`recordings.html?id=${encodeURIComponent(id)}&export=1`) });
}

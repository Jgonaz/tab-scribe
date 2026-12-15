export const DEFAULTS = {
  useMic: true,
  micDeviceId: '',
  myName: 'Yo',
  screenshots: true,
  screenshotIntervalSec: 5,
  screenshotChangePct: 2,          // % de píxeles que tienen que cambiar para guardar captura
  screenshotMaxWidth: 0,           // 0 = resolución real de la pestaña
  screenshotQuality: 90,           // calidad JPEG (%)
  teamsCaptions: true,
  captionTextSelector: '[data-tid="closed-caption-text"]',
  captionAuthorSelector: '[data-tid="author"]',
  glossary: '',                    // vocabulario que se incluye en la transcripción para ayudar a corregirla
  folder: 'TabScribe',             // subcarpeta dentro de Descargas
};

export async function getSettings() {
  return chrome.storage.local.get(DEFAULTS);
}

const TEAMS_HOST = /(^|\.)(teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com)$/i;

export function isTeamsUrl(url) {
  try {
    return TEAMS_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

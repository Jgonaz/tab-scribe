// Estado del permiso de micrófono de la extensión.

/** 'granted' | 'prompt' | 'denied' | 'unknown' */
export async function micPermission() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'unknown';
  }
}

/** Ajustes de Chrome del sitio de la extensión, donde se desbloquea el micrófono. */
export function micSettingsUrl() {
  return `chrome://settings/content/siteDetails?site=${encodeURIComponent(`chrome-extension://${chrome.runtime.id}`)}`;
}

export function openMicPermissionPage() {
  return chrome.tabs.create({ url: chrome.runtime.getURL('mic-permission.html') });
}

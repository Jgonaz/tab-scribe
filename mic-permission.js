import { micSettingsUrl } from './lib/mic.js';

const $ = (id) => document.getElementById(id);

async function closeSoon() {
  setTimeout(async () => {
    const tab = await chrome.tabs.getCurrent().catch(() => null);
    if (tab?.id != null) chrome.tabs.remove(tab.id);
    else window.close();
  }, 1500);
}

async function ask() {
  $('retry').hidden = true;
  $('settings').hidden = true;
  $('denied').hidden = true;
  $('msg').className = '';
  $('msg').innerHTML = 'Chrome te va a preguntar si TabScribe puede usar el micrófono. Pulsa <strong>Permitir</strong>.';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    $('msg').className = 'ok';
    $('msg').textContent = 'Permiso concedido. Ya se grabará tu voz. Esta pestaña se cerrará sola.';
    closeSoon();
  } catch (e) {
    $('msg').className = 'error';
    if (e.name === 'NotAllowedError') {
      $('msg').textContent = 'No se ha concedido el permiso.';
      $('denied').hidden = false;
      $('settings').hidden = false;
    } else if (e.name === 'NotFoundError') {
      $('msg').textContent = 'No se encuentra ningún micrófono conectado.';
    } else {
      $('msg').textContent = `No se pudo acceder al micrófono (${e.name}).`;
    }
    $('retry').hidden = false;
  }
}

$('retry').onclick = ask;
$('settings').onclick = () => chrome.tabs.create({ url: micSettingsUrl() });
ask();

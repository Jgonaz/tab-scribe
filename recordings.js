import { getRecording, listRecordings, putRecording, deleteRecording } from './lib/db.js';
import { getSettings } from './lib/settings.js';
import { fmtClock, folderName, localIso } from './lib/util.js';

const app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const id = params.get('id');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDate = (ts) => new Date(ts).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
const jsonBlob = (obj) => new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });

function setProgress(msg, cls = 'hint') {
  const el = document.getElementById('progress');
  if (!el) return;
  el.textContent = msg;
  el.className = cls;
}

// ---------- Exportación a Descargas ----------

function shotFiles(rec) {
  const used = new Set();
  return rec.screenshots.map((s) => {
    let name = `capturas/${fmtClock(s.tMs, '-')}.jpg`;
    for (let i = 2; used.has(name); i++) name = `capturas/${fmtClock(s.tMs, '-')}_${i}.jpg`;
    used.add(name);
    return { name, tMs: s.tMs, blob: s.blob };
  });
}

function waitDownload(downloadId) {
  return new Promise((resolve, reject) => {
    const listener = (delta) => {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === 'complete') { chrome.downloads.onChanged.removeListener(listener); resolve(); }
      if (delta.state.current === 'interrupted') {
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error(`descarga interrumpida (${delta.error?.current || 'desconocido'})`));
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    chrome.downloads.search({ id: downloadId }).then(([d]) => {
      if (d?.state === 'complete') { chrome.downloads.onChanged.removeListener(listener); resolve(); }
    });
  });
}

async function exportRecording(rec) {
  const st = await getSettings();
  const dir = `${st.folder}/${folderName(rec)}`;
  const shots = shotFiles(rec);
  const files = [
    ['audio.webm', rec.audio.mix],
    ['audio-pestana.webm', rec.audio.tab],
  ];
  if (rec.audio.mic) files.push(['audio-micro.webm', rec.audio.mic]);
  for (const s of shots) files.push([s.name, s.blob]);
  if (rec.captions?.length) files.push(['subtitulos-teams.json', jsonBlob(rec.captions)]);

  const meta = {
    app: 'TabScribe',
    version: 2,
    title: rec.title,
    url: rec.url,
    isTeams: rec.isTeams,
    startedAt: localIso(rec.startedAt),
    durationMs: rec.durationMs,
    myName: rec.myName,
    files: {
      mix: 'audio.webm',
      tab: 'audio-pestana.webm',
      mic: rec.audio.mic ? 'audio-micro.webm' : null,
      captions: rec.captions?.length ? 'subtitulos-teams.json' : null,
    },
    screenshots: shots.map((s) => ({ file: s.name, tMs: s.tMs })),
  };
  files.push(['reunion.json', jsonBlob(meta)]); // el último: su presencia indica que la carpeta está completa

  let firstId = null;
  await chrome.downloads.setUiOptions({ enabled: false }).catch(() => {});
  try {
    for (const [i, [name, blob]] of files.entries()) {
      setProgress(`Guardando ${i + 1}/${files.length}: ${name}`);
      const url = URL.createObjectURL(blob);
      try {
        const dlId = await chrome.downloads.download({ url, filename: `${dir}/${name}`, conflictAction: 'overwrite', saveAs: false });
        firstId ??= dlId;
        await waitDownload(dlId);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } finally {
    await chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
  }
  rec.exportedTo = dir;
  rec.exportDownloadId = firstId;
  await putRecording(rec);
  return dir;
}

// ---------- Vistas ----------

async function renderList() {
  const recs = (await listRecordings()).sort((a, b) => b.startedAt - a.startedAt);
  app.innerHTML = `<h1>Grabaciones</h1>
    <div class="list">${recs.length ? recs.map((r) => `
      <a class="item" href="?id=${encodeURIComponent(r.id)}">
        <strong>${esc(r.title)}</strong><br>
        <span class="hint">${fmtDate(r.startedAt)} · ${fmtClock(r.durationMs)} · ${r.exportedTo ? 'exportada' : 'sin exportar'}</span>
      </a>`).join('') : '<p class="hint">Aún no hay grabaciones.</p>'}</div>`;
}

function renderExported(rec) {
  const el = document.getElementById('exported');
  if (!rec.exportedTo) { el.innerHTML = ''; return; }
  const winPath = `Descargas\\${rec.exportedTo.replaceAll('/', '\\')}`;
  el.innerHTML = `<p class="ok">Exportada en <code class="path">${esc(winPath)}</code></p>
    <p class="hint">La carpeta contiene el audio, las capturas y <code>reunion.json</code> con los metadatos, lista para transcribir o procesar con la herramienta que prefieras.</p>`;
  document.getElementById('openFolder').disabled = !rec.exportDownloadId;
}

async function renderDetail() {
  const rec = await getRecording(id);
  if (!rec) { app.innerHTML = '<p>No existe esa grabación. <a href="recordings.html">Ver todas</a></p>'; return; }
  if (rec.version !== 2) {
    app.innerHTML = `<p>Esta grabación es de la versión anterior de TabScribe y no se puede exportar con el formato nuevo.</p>
      <p><a href="recordings.html">← Todas</a> · <button id="del">Borrar</button></p>`;
    document.getElementById('del').onclick = async () => { await deleteRecording(rec.id); location.href = 'recordings.html'; };
    return;
  }
  document.title = `TabScribe · ${rec.title}`;
  const shots = rec.screenshots || [];
  const caps = rec.captions || [];

  app.innerHTML = `
    <p><a href="recordings.html">← Todas las grabaciones</a></p>
    <h1>${esc(rec.title)}</h1>
    <div class="meta">${fmtDate(rec.startedAt)} · ${fmtClock(rec.durationMs)} · ${rec.hasMic ? 'pestaña + tu micro' : 'solo pestaña'}
      · ${shots.length} capturas${rec.isTeams ? ` · ${caps.length} subtítulos de Teams` : ''}</div>
    <audio controls src="${URL.createObjectURL(rec.audio.mix)}"></audio>
    <div class="row">
      <button id="export" class="primary">${rec.exportedTo ? 'Volver a exportar' : 'Exportar a Descargas'}</button>
      <button id="openFolder" disabled>Abrir carpeta</button>
      <button id="del">Borrar</button>
    </div>
    <div id="progress" class="hint"></div>
    <div id="exported"></div>
    ${shots.length ? `<h2>Capturas</h2><div class="shots">${shots.map((s) => `
      <figure><img loading="lazy" src="${URL.createObjectURL(s.blob)}"><figcaption>${fmtClock(s.tMs)}</figcaption></figure>`).join('')}</div>` : ''}
    ${caps.length ? `<h2>Subtítulos de Teams</h2><div class="captions">${caps.map((c) => `
      <p><span class="t">${fmtClock(c.startMs)}</span><strong>${esc(c.speaker || '¿?')}:</strong> ${esc(c.text)}</p>`).join('')}</div>` : ''}`;

  renderExported(rec);
  document.getElementById('openFolder').onclick = () => rec.exportDownloadId && chrome.downloads.show(rec.exportDownloadId);
  document.getElementById('del').onclick = async () => {
    if (!confirm('¿Borrar esta grabación de la extensión? Lo ya exportado a Descargas no se toca.')) return;
    await deleteRecording(rec.id);
    location.href = 'recordings.html';
  };
  const doExport = async () => {
    const btn = document.getElementById('export');
    btn.disabled = true;
    try {
      await exportRecording(rec);
      setProgress('');
      renderExported(rec);
      btn.textContent = 'Volver a exportar';
    } catch (e) {
      setProgress(`Error al exportar: ${e.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  };
  document.getElementById('export').onclick = doExport;
  if (params.get('export') === '1' && !rec.exportedTo) doExport();
}

(id ? renderDetail() : renderList()).catch((e) => {
  app.innerHTML = `<p class="error">Error: ${esc(e.message)}</p>`;
});

import { getRecording, listRecordings, putRecording, deleteRecording } from './lib/db.js';
import { getSettings } from './lib/settings.js';
import { getExportDir, dirPermission, writeFile } from './lib/fsdir.js';
import { fmtClock, folderName, localIso } from './lib/util.js';
import { buildCaptionsTranscript, parseGlossary, TRANSCRIPT_NOTICE } from './lib/transcript.js';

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

// ---------- Exportación ----------

function shotFiles(rec) {
  const used = new Set();
  return rec.screenshots.map((s) => {
    let name = `capturas/${fmtClock(s.tMs, '-')}.jpg`;
    for (let i = 2; used.has(name); i++) name = `capturas/${fmtClock(s.tMs, '-')}_${i}.jpg`;
    used.add(name);
    return { name, tMs: s.tMs, blob: s.blob };
  });
}

/** Lista ordenada de [ruta, blob]: audios, subtítulos y transcripción, capturas y reunion.json el último. */
async function exportFiles(rec) {
  const glossary = parseGlossary((await getSettings()).glossary);
  const shots = shotFiles(rec);
  const files = [
    ['audio.webm', rec.audio.mix],
    ['audio-pestana.webm', rec.audio.tab],
  ];
  if (rec.audio.mic) files.push(['audio-micro.webm', rec.audio.mic]);
  const hasCaptions = !!rec.captions?.length;
  const shotList = shots.map((s) => ({ file: s.name, tMs: s.tMs }));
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
      captions: hasCaptions ? 'subtitulos-teams.json' : null,
      transcript: hasCaptions ? 'transcripcion-teams.md' : null,
    },
    transcriptSource: hasCaptions ? 'teams-live-captions' : null,
    transcriptNotice: hasCaptions ? TRANSCRIPT_NOTICE : null,
    glossary,
    screenshots: shotList,
  };
  if (hasCaptions) {
    files.push(['subtitulos-teams.json', jsonBlob(rec.captions)]);
    const md = buildCaptionsTranscript(meta, rec.captions, shotList, glossary);
    files.push(['transcripcion-teams.md', new Blob([md], { type: 'text/markdown' })]);
  }
  for (const s of shots) files.push([s.name, s.blob]);
  files.push(['reunion.json', jsonBlob(meta)]); // su presencia indica que la carpeta está completa
  return files;
}

/** Escribe en la carpeta elegida en Opciones (sin pasar por las descargas de Chrome). */
async function exportToDir(rec, root) {
  const name = folderName(rec);
  const dir = await root.getDirectoryHandle(name, { create: true });
  const files = await exportFiles(rec);
  for (const [i, [path, blob]] of files.entries()) {
    setProgress(`Guardando ${i + 1}/${files.length}: ${path}`);
    await writeFile(dir, path, blob);
  }
  rec.exportedTo = `${root.name}\\${name}`;
  rec.exportMode = 'dir';
  rec.exportDownloadId = null;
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

/** Alternativa sin carpeta elegida: descargas de Chrome a Descargas/<subcarpeta>/. */
async function exportToDownloads(rec) {
  const st = await getSettings();
  const dir = `${st.folder}/${folderName(rec)}`;
  const files = await exportFiles(rec);
  let firstId = null;
  await chrome.downloads.setUiOptions({ enabled: false }).catch(() => {});
  try {
    for (const [i, [path, blob]] of files.entries()) {
      setProgress(`Guardando ${i + 1}/${files.length}: ${path}`);
      const url = URL.createObjectURL(blob);
      try {
        const dlId = await chrome.downloads.download({ url, filename: `${dir}/${path}`, conflictAction: 'overwrite', saveAs: false });
        firstId ??= dlId;
        await waitDownload(dlId);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } finally {
    await chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
  }
  rec.exportedTo = `Descargas\\${dir.replaceAll('/', '\\')}`;
  rec.exportMode = 'downloads';
  rec.exportDownloadId = firstId;
}

/**
 * Exporta la grabación. Devuelve 'done', o 'needs-permission' si hay carpeta
 * elegida pero el navegador pide confirmar el acceso (requiere un clic).
 */
async function exportRecording(rec, interactive) {
  const root = await getExportDir();
  if (root) {
    const perm = await dirPermission(root, interactive);
    if (perm !== 'granted') {
      if (!interactive) return 'needs-permission';
      throw new Error('No se concedió acceso a la carpeta de destino.');
    }
    await exportToDir(rec, root);
  } else {
    await exportToDownloads(rec);
  }
  await putRecording(rec);
  return 'done';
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
  el.innerHTML = `<p class="ok">Exportada en <code class="path">${esc(rec.exportedTo)}</code></p>
    <p class="hint">La carpeta contiene el audio, las capturas y <code>reunion.json</code> con los metadatos, lista para transcribir o procesar con la herramienta que prefieras.</p>`;
  document.getElementById('openFolder').hidden = !rec.exportDownloadId;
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
      <button id="export" class="primary">${rec.exportedTo ? 'Volver a exportar' : 'Exportar'}</button>
      <button id="openFolder" hidden>Abrir carpeta</button>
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
    if (!confirm('¿Borrar esta grabación de la extensión? Lo ya exportado no se toca.')) return;
    await deleteRecording(rec.id);
    location.href = 'recordings.html';
  };
  const doExport = async (interactive) => {
    const btn = document.getElementById('export');
    btn.disabled = true;
    try {
      const result = await exportRecording(rec, interactive);
      if (result === 'needs-permission') {
        setProgress('Chrome pide confirmar el acceso a la carpeta de destino: pulsa «Exportar» y acepta (elige «Permitir en cada visita» para que no vuelva a preguntar).', 'error');
        return;
      }
      setProgress('');
      renderExported(rec);
      btn.textContent = 'Volver a exportar';
    } catch (e) {
      setProgress(`Error al exportar: ${e.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  };
  document.getElementById('export').onclick = () => doExport(true);
  if (params.get('export') === '1' && !rec.exportedTo) doExport(false);
}

(id ? renderDetail() : renderList()).catch((e) => {
  app.innerHTML = `<p class="error">Error: ${esc(e.message)}</p>`;
});

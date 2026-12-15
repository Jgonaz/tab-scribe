// Carpeta de destino elegida con la File System Access API. Escribir ahí no
// pasa por las descargas de Chrome: no hay diálogos ni barra de descargas.
import { kvGet, kvSet, kvDelete } from './db.js';

const KEY = 'exportDir';

export const getExportDir = () => kvGet(KEY);
export const clearExportDir = () => kvDelete(KEY);

/** Abre el selector de carpeta (necesita un clic del usuario). */
export async function pickExportDir() {
  const handle = await window.showDirectoryPicker({ id: 'tabscribe', mode: 'readwrite', startIn: 'downloads' });
  await kvSet(KEY, handle);
  return handle;
}

/** 'granted' | 'prompt' | 'denied'. Con interactive=true (tras un clic) pide el permiso si hace falta. */
export async function dirPermission(handle, interactive = false) {
  const opts = { mode: 'readwrite' };
  let state = await handle.queryPermission(opts);
  if (state === 'prompt' && interactive) state = await handle.requestPermission(opts);
  return state;
}

export async function writeFile(dir, path, blob) {
  const parts = path.split('/');
  const name = parts.pop();
  let d = dir;
  for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(blob);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

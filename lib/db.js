// Almacenamiento local en IndexedDB (origen de la extensión):
//   recordings: las grabaciones
//   kv:         ajustes que no caben en chrome.storage (p. ej. el handle de la carpeta de destino)
const DB_NAME = 'tabscribe';
const STORE = 'recordings';
const KV = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const result = fn(tx.objectStore(storeName));
    tx.oncomplete = () => { db.close(); resolve(result?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const putRecording = (rec) => run(STORE, 'readwrite', (s) => s.put(rec));
export const getRecording = (id) => run(STORE, 'readonly', (s) => s.get(id));
export const listRecordings = () => run(STORE, 'readonly', (s) => s.getAll());
export const deleteRecording = (id) => run(STORE, 'readwrite', (s) => s.delete(id));

export const kvGet = (key) => run(KV, 'readonly', (s) => s.get(key));
export const kvSet = (key, value) => run(KV, 'readwrite', (s) => s.put(value, key));
export const kvDelete = (key) => run(KV, 'readwrite', (s) => s.delete(key));

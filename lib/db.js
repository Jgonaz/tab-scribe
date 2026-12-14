// Almacenamiento local de grabaciones en IndexedDB (origen de la extensión).
const DB_NAME = 'tabscribe';
const STORE = 'recordings';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(result?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const putRecording = (rec) => run('readwrite', (s) => s.put(rec));
export const getRecording = (id) => run('readonly', (s) => s.get(id));
export const listRecordings = () => run('readonly', (s) => s.getAll());
export const deleteRecording = (id) => run('readwrite', (s) => s.delete(id));

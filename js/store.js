// Lokaler Speicher im Browser (IndexedDB).
//
// Eine Datenbank je Gruppe (Abrechnungsgruppe = ein Daten-Repo):
//   entries – Cache aller Buchungen: {path, sha, entry}
//   outbox  – noch nicht hochgeladene Änderungen: {key, kind, path, entry|config, at}
//   kv      – config.json, configSha, lastSync
// Dazu eine Meta-Datenbank "haushaltsbuch-meta" mit der Gruppenliste (inkl. Tokens)
// und der aktiven Gruppe. Die erste Gruppe aus Version 1 behält ihre alte Datenbank
// "haushaltsbuch" (ID "default"), damit nichts kopiert werden muss.

const handles = new Map();

function openDb(name) {
  if (!handles.has(name)) {
    handles.set(name, new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('entries', { keyPath: 'path' });
        db.createObjectStore('outbox', { keyPath: 'key', autoIncrement: true });
        db.createObjectStore('kv', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }
  return handles.get(name);
}

function makeStore(dbName) {
  async function run(storeName, mode, fn) {
    const db = await openDb(dbName);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = fn(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  return {
    dbName,
    getAllEntries: () => run('entries', 'readonly', (s) => s.getAll()),
    getEntry: (path) => run('entries', 'readonly', (s) => s.get(path)),
    putEntry: (rec) => run('entries', 'readwrite', (s) => s.put(rec)),
    deleteEntry: (path) => run('entries', 'readwrite', (s) => s.delete(path)),

    getOutbox: () => run('outbox', 'readonly', (s) => s.getAll()),
    addOutbox: (op) => run('outbox', 'readwrite', (s) => s.add({ ...op, at: new Date().toISOString() })),
    removeOutbox: (key) => run('outbox', 'readwrite', (s) => s.delete(key)),

    async get(key, fallback = null) {
      const rec = await run('kv', 'readonly', (s) => s.get(key));
      return rec ? rec.value : fallback;
    },
    set: (key, value) => run('kv', 'readwrite', (s) => s.put({ key, value })),
    del: (key) => run('kv', 'readwrite', (s) => s.delete(key)),

    async clearAll() {
      for (const name of ['entries', 'outbox', 'kv']) await run(name, 'readwrite', (s) => s.clear());
    },
  };
}

export const meta = makeStore('haushaltsbuch-meta');

const groupStores = new Map();
export function groupDbName(gid) {
  return gid === 'default' ? 'haushaltsbuch' : `haushaltsbuch-g-${gid}`;
}
export function groupStore(gid) {
  if (!groupStores.has(gid)) groupStores.set(gid, makeStore(groupDbName(gid)));
  return groupStores.get(gid);
}

export async function deleteGroupDb(gid) {
  const name = groupDbName(gid);
  const h = handles.get(name);
  if (h) (await h).close();
  handles.delete(name);
  groupStores.delete(gid);
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

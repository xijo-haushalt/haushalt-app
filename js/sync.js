// Abgleich zwischen lokalem Speicher und Daten-Repo einer Gruppe.
//
// Ablauf von syncGroup():
//   1. flush(): Warteschlange (outbox) der Reihe nach hochladen. Ohne Netz bricht sie
//      ab und behält die restlichen Einträge für den nächsten Versuch.
//   2. pull(): Dateiliste holen, nur neue/geänderte Dateien laden (Vergleich über SHA),
//      gelöschte Dateien lokal entfernen. Jede Datei wird streng geprüft (validate.js);
//      ungültige Dateien werden übersprungen und gemeldet, nie angezeigt.
// Konflikte (gleiche Datei gleichzeitig bearbeitet): die letzte Änderung gewinnt.

import { GitHub, GitHubError } from './github.js';
import { groupStore } from './store.js';
import { encodeFile, decodeFile } from './codec.js';
import { validateConfig, validateEntry } from './validate.js';

export const CONFIG_PATH = 'config.json';
const ENTRY_RE = /^entries\/\d{4}\/\d{2}\/[A-Za-z0-9_-]{1,80}\.json$/;

const cats = (rows) => rows.map(([id, icon, name]) => ({ id, icon, name, archived: false }));

export const CATEGORY_PRESETS = {
  haushalt: cats([
    ['lebensmittel', '🛒', 'Lebensmittel'],
    ['drogerie', '🧴', 'Drogerie'],
    ['haushalt', '🏠', 'Haushalt & Einrichtung'],
    ['wohnen', '💡', 'Wohnkosten'],
    ['restaurant', '🍽️', 'Restaurant & Café'],
    ['freizeit', '🎟️', 'Freizeit & Kultur'],
    ['reisen', '✈️', 'Reisen & Urlaub'],
    ['mobilitaet', '🚆', 'Mobilität'],
    ['sport', '🚴', 'Sport & Outdoor'],
    ['geschenke', '🎁', 'Geschenke'],
    ['gesundheit', '💊', 'Gesundheit'],
    ['kleidung', '👕', 'Kleidung'],
    ['abos', '📺', 'Abos & Verträge'],
    ['sonstiges', '📦', 'Sonstiges'],
  ]),
  reise: cats([
    ['unterkunft', '🏨', 'Unterkunft'],
    ['essen', '🍜', 'Essen & Trinken'],
    ['lebensmittel', '🛒', 'Einkauf'],
    ['transport', '🚆', 'Transport'],
    ['tickets', '🎟️', 'Eintritt & Tickets'],
    ['aktivitaeten', '🎯', 'Aktivitäten'],
    ['sonstiges', '📦', 'Sonstiges'],
  ]),
};

export function makeConfig({ name = '', currency = 'EUR', people, preset = 'haushalt' }) {
  return {
    schema: 2,
    name,
    currency,
    people: people.map((n, i) => ({ id: `p${i + 1}`, name: n })),
    categories: CATEGORY_PRESETS[preset] || CATEGORY_PRESETS.haushalt,
    rates: {},
    encryption: null, // vorbereitet, siehe js/codec.js
  };
}

export function nextPersonId(config) {
  const nums = config.people.map((p) => Number(/^p(\d+)$/.exec(p.id)?.[1] || 0));
  return `p${Math.max(0, ...nums) + 1}`;
}

export function newEntryPath(personId, now = new Date()) {
  const iso = now.toISOString(); // 2026-11-22T15:30:12.345Z
  const stamp = iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const a = new Uint8Array(3);
  crypto.getRandomValues(a);
  const rand = [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `entries/${iso.slice(0, 4)}/${iso.slice(5, 7)}/${stamp}-${personId}-${rand}.json`;
}

export function clientFor(group) {
  if (!group?.owner || !group?.repo || !group?.token) return null;
  return new GitHub({ owner: group.owner, repo: group.repo, token: group.token });
}

function isNetworkError(err) {
  return !(err instanceof GitHubError) && (err instanceof TypeError || err?.name === 'TypeError');
}

async function putWithRetry(gh, path, text, message, sha) {
  try {
    return await gh.writeFile(path, text, message, sha);
  } catch (err) {
    if (!(err instanceof GitHubError) || !err.isConflict) throw err;
    // SHA veraltet oder Branch hat sich bewegt: aktuellen Stand holen, nochmal (letzte gewinnt).
    await new Promise((r) => setTimeout(r, 400 + Math.random() * 600));
    const remote = await gh.readFile(path);
    return gh.writeFile(path, text, message, remote?.sha);
  }
}

export async function flush(gh, st, me) {
  const ops = (await st.getOutbox()).sort((a, b) => a.key - b.key);
  let done = 0;
  for (const op of ops) {
    if (op.kind === 'put') {
      const cached = await st.getEntry(op.path);
      const text = await encodeFile(op.entry);
      const verb = cached ? 'Bearbeitet' : 'Neu';
      const label = String(op.entry.note || op.entry.category || op.entry.type).slice(0, 60);
      const sha = await putWithRetry(gh, op.path, text, `${verb}: ${label} (${me})`, cached?.sha);
      await st.putEntry({ path: op.path, sha, entry: op.entry });
    } else if (op.kind === 'delete') {
      let sha = (await st.getEntry(op.path))?.sha;
      if (!sha) sha = (await gh.readFile(op.path))?.sha;
      if (sha) {
        try {
          await gh.deleteFile(op.path, sha, `Gelöscht (${me})`);
        } catch (err) {
          if (!(err instanceof GitHubError) || !err.isConflict) throw err;
          const remote = await gh.readFile(op.path);
          if (remote) await gh.deleteFile(op.path, remote.sha, `Gelöscht (${me})`);
        }
      }
      await st.deleteEntry(op.path);
    } else if (op.kind === 'config') {
      const text = await encodeFile(op.config); // config.json bleibt immer Klartext
      const remote = await gh.readFile(CONFIG_PATH);
      const sha = await putWithRetry(gh, CONFIG_PATH, text, `Einstellungen geändert (${me})`, remote?.sha);
      await st.set('config', op.config);
      await st.set('configSha', sha);
    }
    await st.removeOutbox(op.key);
    done += 1;
  }
  return done;
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function pull(gh, st, onProgress = () => {}) {
  const files = await gh.listFiles();
  const outbox = await st.getOutbox();
  const rejected = [];

  const cfgNode = files.find((f) => f.path === CONFIG_PATH);
  if (cfgNode && !outbox.some((o) => o.kind === 'config') && cfgNode.sha !== (await st.get('configSha'))) {
    let config;
    try {
      config = validateConfig(await decodeFile(await gh.readBlob(cfgNode.sha)));
    } catch (err) {
      if (isNetworkError(err) || err instanceof GitHubError) throw err;
      throw new Error(`config.json ungültig: ${err.message}`);
    }
    await st.set('config', config);
    await st.set('configSha', cfgNode.sha);
  }

  const remote = files.filter((f) => ENTRY_RE.test(f.path));
  const cached = new Map((await st.getAllEntries()).map((r) => [r.path, r.sha]));
  const todo = remote.filter((f) => cached.get(f.path) !== f.sha);
  let n = 0;
  await mapLimit(todo, 6, async (f) => {
    try {
      const entry = validateEntry(await decodeFile(await gh.readBlob(f.sha)));
      await st.putEntry({ path: f.path, sha: f.sha, entry });
    } catch (err) {
      if (isNetworkError(err) || err instanceof GitHubError) throw err;
      rejected.push({ path: f.path, reason: err.message });
      await st.deleteEntry(f.path); // eine früher gültige Version nicht weiter anzeigen
    }
    onProgress(++n, todo.length);
  });

  const remotePaths = new Set(remote.map((f) => f.path));
  for (const path of cached.keys()) if (!remotePaths.has(path)) await st.deleteEntry(path);

  await st.set('rejected', rejected);
  await st.set('lastSync', new Date().toISOString());
  return { hasConfig: !!cfgNode, fetched: todo.length, rejected };
}

const running = new Map();
export function syncGroup(group, opts = {}) {
  // Verhindert parallele Läufe je Gruppe.
  if (!running.has(group.id)) {
    running.set(group.id, (async () => {
      const gh = clientFor(group);
      if (!gh) return { status: 'unconfigured' };
      const st = groupStore(group.id);
      try {
        const pushed = await flush(gh, st, group.me || '?');
        const res = await pull(gh, st, opts.onProgress);
        return { status: 'ok', pushed, ...res };
      } catch (err) {
        if (isNetworkError(err)) return { status: 'offline' };
        if (err instanceof GitHubError && err.isAuth) return { status: 'auth', message: err.message };
        return { status: 'error', message: err.message };
      }
    })().finally(() => running.delete(group.id)));
  }
  return running.get(group.id);
}

export async function initRepo(gh, st, opts) {
  const config = makeConfig(opts);
  validateConfig(config);
  const sha = await gh.writeFile(CONFIG_PATH, await encodeFile(config), 'Abrechnungsgruppe eingerichtet');
  await gh.writeFile('README.md',
    `# ${config.name || 'Haushaltsbuch'} – Daten\n\nDieses Repo wird von der Haushaltsbuch-App beschrieben. ` +
    'Eine JSON-Datei pro Buchung unter `entries/JJJJ/MM/`, Personen und Kategorien in `config.json`.\n',
    'README');
  await st.set('config', config);
  await st.set('configSha', sha);
  return config;
}

export async function backupJson(st, group) {
  const config = await st.get('config');
  const entries = await st.getAllEntries();
  return JSON.stringify({
    app: 'haushaltsbuch', format: 1, exported_at: new Date().toISOString(),
    group: { label: group.label, owner: group.owner, repo: group.repo },
    files: { [CONFIG_PATH]: config, ...Object.fromEntries(entries.map((r) => [r.path, r.entry])) },
  }, null, 2);
}

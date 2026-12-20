// Gruppenverwaltung auf dem Gerät und Einladungslinks.
//
// Eine Gruppe = ein Daten-Repo + ein Token + "wer bin ich in dieser Gruppe".
// Datensatz: {id, label, owner, repo, token, me, via: 'token'|'invite', added_at}
//
// Einladungslink: <App-URL>#join=<base64url(JSON)>
// Der Teil nach "#" wird vom Browser nie an einen Server geschickt (auch nicht an
// GitHub Pages). Der Link enthält trotzdem einen Schlüssel: wer ihn hat, kann die Gruppe
// lesen und ändern. Deshalb Gruppen-Tokens nur für das eine Repo und mit Ablaufdatum.

import { meta, groupStore, deleteGroupDb } from './store.js';

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const TOKEN_RE = /^(github_pat_|ghp_)[A-Za-z0-9_]{10,300}$/;

export const listGroups = async () => meta.get('groups', []);
export const saveGroups = (list) => meta.set('groups', list);
export const getActiveId = async () => meta.get('active', null);
export const setActiveId = (id) => meta.set('active', id);

export async function getGroup(id) {
  return (await listGroups()).find((g) => g.id === id) || null;
}

export async function upsertGroup(group) {
  const list = await listGroups();
  const i = list.findIndex((g) => g.id === group.id);
  if (i >= 0) list[i] = { ...list[i], ...group };
  else list.push(group);
  await saveGroups(list);
  return group;
}

export async function removeGroup(id) {
  await saveGroups((await listGroups()).filter((g) => g.id !== id));
  await deleteGroupDb(id);
  if ((await getActiveId()) === id) await setActiveId((await listGroups())[0]?.id ?? null);
}

export function newGroupId() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return [...a].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}

export function validConnection({ owner, repo, token }) {
  return NAME_RE.test(owner || '') && NAME_RE.test(repo || '') && TOKEN_RE.test(token || '');
}

export async function findByRepo(owner, repo) {
  return (await listGroups()).find((g) => g.owner.toLowerCase() === owner.toLowerCase()
    && g.repo.toLowerCase() === repo.toLowerCase()) || null;
}

// Version 1 hatte genau eine Gruppe mit Einstellungen in der Datenbank "haushaltsbuch".
export async function migrateV1() {
  if (await meta.get('groups')) return;
  const old = groupStore('default');
  const s = await old.get('settings');
  if (s?.token && s.owner && s.repo) {
    await saveGroups([{
      id: 'default', label: 'Haushalt', owner: s.owner, repo: s.repo, token: s.token,
      me: s.me || null, via: 'token', added_at: new Date().toISOString(),
    }]);
    await setActiveId('default');
    await old.del('settings');
  } else {
    await saveGroups([]);
  }
}

function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function makeInviteLink(appUrl, group) {
  const payload = { v: 1, o: group.owner, r: group.repo, t: group.token, n: group.label };
  return `${appUrl.split('#')[0]}#join=${b64urlEncode(JSON.stringify(payload))}`;
}

export function parseInvite(hash) {
  // -> {owner, repo, token, label} oder null (bei jedem Formfehler)
  const m = /^#join=([A-Za-z0-9_-]{10,2000})$/.exec(hash || '');
  if (!m) return null;
  try {
    const p = JSON.parse(b64urlDecode(m[1]));
    const inv = { owner: p.o, repo: p.r, token: p.t, label: typeof p.n === 'string' ? p.n.slice(0, 60) : '' };
    return validConnection(inv) ? inv : null;
  } catch {
    return null;
  }
}

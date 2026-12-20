// Oberfläche des Haushaltsbuchs. Kein Framework: jede Ansicht ist eine render*-Funktion,
// Klicks laufen über data-action / data-tab (Event-Delegation).
//
// Sicherheitsregel für diese Datei: Jeder Wert, der aus einer Datei, vom Netz oder aus
// einer Eingabe stammt, geht nur über esc() ins HTML (auch in Attributen) oder ist eine
// per Number() erzwungene Zahl. Daten aus Repos sind zusätzlich durch validate.js geprüft.

import * as L from './ledger.js';
import { groupStore } from './store.js';
import {
  syncGroup, clientFor, pull, initRepo, newEntryPath, nextPersonId, backupJson,
} from './sync.js';
import { GitHubError } from './github.js';
import { validateConfig, CUR_RE } from './validate.js';
import {
  listGroups, getActiveId, setActiveId, upsertGroup, removeGroup, newGroupId, migrateV1,
  makeInviteLink, parseInvite, findByRepo, validConnection,
} from './groups.js';
import { fetchRate, COMMON_CURRENCIES } from './rates.js';

const APP_VERSION = '2.0.0';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;',
}[c]));

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const monthFmt = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });
const monthShort = new Intl.DateTimeFormat('de-DE', { month: 'narrow' });
const dayFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'long' });
const asDate = (s) => new Date(`${s}T12:00:00`);
const monthLabel = (key) => monthFmt.format(asDate(`${key}-01`));
const rateFmt = (r) => String(Number(r)).replace('.', ',');
const parseRate = (s) => {
  const v = Number(String(s).trim().replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(v) && v > 0 && v < 1e7 ? v : NaN;
};

const state = {
  groups: [],
  group: null,      // aktive Gruppe {id, label, owner, repo, token, me}
  st: null,         // Speicher der aktiven Gruppe
  config: null,     // geprüfte config.json
  records: [],      // [{path, entry, pending}]
  outboxCount: 0,
  rejected: [],
  tab: 'capture',
  month: today().slice(0, 7),
  statsMode: 'all',
  filter: '',
  editPath: null,
  form: null,
  sync: { status: 'idle' },
  msg: '',          // Meldung in Gruppen-/Setup-Ansicht
  invite: null,     // geparster Einladungslink
  pendingInit: null, // {groupId} wenn Repo leer ist
};

// ---------- Daten ----------

async function loadLocal() {
  state.groups = await listGroups();
  const activeId = await getActiveId();
  state.group = state.groups.find((g) => g.id === activeId) || state.groups[0] || null;
  if (!state.group) {
    Object.assign(state, { st: null, config: null, records: [], outboxCount: 0, rejected: [] });
    return;
  }
  state.st = groupStore(state.group.id);
  const st = state.st;
  let config = await st.get('config');
  const cached = await st.getAllEntries();
  const outbox = (await st.getOutbox()).sort((a, b) => a.key - b.key);
  const map = new Map(cached.map((r) => [r.path, { path: r.path, entry: r.entry, pending: false }]));
  for (const op of outbox) {
    if (op.kind === 'put') map.set(op.path, { path: op.path, entry: op.entry, pending: true });
    if (op.kind === 'delete') map.delete(op.path);
    if (op.kind === 'config') config = op.config;
  }
  try { state.config = config ? validateConfig(config) : null; } catch { state.config = null; }
  state.records = [...map.values()].filter((r) => L.isActive(r.entry));
  state.outboxCount = outbox.length;
  state.rejected = await st.get('rejected', []);
}

const people = () => state.config?.people ?? [];
const peopleIds = () => people().map((p) => p.id);
const pname = (id) => people().find((p) => p.id === id)?.name ?? id;
const me = () => state.group?.me;
const base = () => state.config?.currency || 'EUR';
const money = (c) => L.formatMoney(c, base());
const entries = () => state.records.map((r) => r.entry);
const isPair = () => people().length === 2;
function cat(id) {
  return state.config?.categories.find((c) => c.id === id) ?? { id, icon: '❔', name: id || 'Ohne Kategorie' };
}
const ready = () => !!(state.group && state.config && me() && peopleIds().includes(me()));

async function queue(op) {
  await state.st.addOutbox(op);
  await loadLocal();
  scheduleSync(600);
}

// ---------- Sync ----------

let syncTimer = null;
function scheduleSync(delay = 0) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

async function runSync() {
  const g = state.group;
  if (!g) return;
  state.sync = { status: 'running' };
  renderSyncButton();
  const res = await syncGroup(g);
  if (state.group?.id !== g.id) return; // inzwischen Gruppe gewechselt
  state.sync = res;
  await loadLocal();
  renderSyncButton();
  if (res.status === 'auth') toast('GitHub lehnt den Token ab – Gruppe neu verbinden oder neuen Einladungslink holen.');
  if (res.status === 'error') toast(`Sync-Fehler: ${res.message}`);
  if (res.rejected?.length) toast(`${res.rejected.length} ungültige Datei(en) ignoriert – siehe Setup.`);
  if (!(state.tab === 'capture' && state.form)) render(); // laufende Eingabe nicht zerstören
}

function renderSyncButton() {
  const btn = $('#sync');
  const n = state.outboxCount;
  const s = state.sync.status;
  let text = 'Synchron ✓';
  let cls = '';
  if (!state.group) text = 'Nicht verbunden';
  else if (s === 'running') text = 'Sync …';
  else if (s === 'offline') { text = n ? `Offline · ${n} wartend` : 'Offline'; cls = 'pending'; }
  else if (s === 'auth' || s === 'error') { text = 'Sync-Fehler'; cls = 'error'; }
  else if (n) { text = `${n} wartend`; cls = 'pending'; }
  btn.textContent = text;
  btn.className = `sync ${cls}`;
  $('#title').textContent = `${state.group?.label || 'Haushaltsbuch'} ▾`;
}

// ---------- Ansichten ----------

function render() {
  for (const b of $$('#tabs button')) b.classList.toggle('active', b.dataset.tab === state.tab);
  const view = $('#view');
  renderSyncButton();
  if (state.tab === 'groups') return renderGroups(view);
  if (!state.group) { state.tab = 'groups'; return renderGroups(view); }
  if (state.tab !== 'settings' && !ready()) {
    view.innerHTML = `<div class="card empty">Diese Gruppe ist auf diesem Gerät noch nicht fertig eingerichtet.<br><br>
      <button class="btn primary" type="button" data-tab="settings">Zum Setup</button></div>`;
    return;
  }
  ({ capture: renderCapture, list: renderList, balance: renderBalance, stats: renderStats, settings: renderSettings })[state.tab](view);
}

function monthNav() {
  return `<div class="monthnav">
    <button type="button" data-action="month" data-delta="-1" aria-label="Vormonat">‹</button>
    <strong>${esc(monthLabel(state.month))}</strong>
    <button type="button" data-action="month" data-delta="1" aria-label="Nächster Monat">›</button>
  </div>`;
}

// --- Erfassen ---

function pairMode(weights) {
  const [a, b] = peopleIds();
  const wa = weights[a] || 0;
  const wb = weights[b] || 0;
  if (wa > 0 && wa === wb) return 'half';
  if (wa > 0 && !wb) return a;
  if (wb > 0 && !wa) return b;
  return 'custom';
}

function newForm(entry = null, keep = {}) {
  const ids = peopleIds();
  if (entry) {
    const w = Object.fromEntries(ids.map((id) => [id, entry.split[id] || 0]));
    const o = entry.original;
    const cur = o ? o.currency : base();
    const d = L.currencyDigits(cur);
    const amt = o ? o.amount : entry.amount;
    const total = ids.reduce((s, id) => s + w[id], 0) || 1;
    return {
      amount: (amt / 10 ** d).toFixed(d).replace('.', ','),
      currency: cur, rate: o ? rateFmt(o.rate) : '',
      category: entry.category, note: entry.note || '', date: entry.date, paid_by: entry.paid_by,
      weights: w, mode: isPair() ? pairMode(w) : 'custom',
      pct: Math.round(((w[ids[0]] || 0) / total) * 100), showWeights: !isPair() && new Set(Object.values(w).filter((x) => x > 0)).size > 1,
    };
  }
  const currency = keep.currency || base();
  return {
    amount: '', currency, rate: keep.rate || (currency !== base() && state.config.rates[currency] ? rateFmt(state.config.rates[currency]) : ''),
    category: null, note: '', date: keep.date || today(), paid_by: keep.paid_by || me(),
    weights: Object.fromEntries(ids.map((id) => [id, isPair() ? 50 : 1])), mode: 'half', pct: 50, showWeights: false,
  };
}

function currencyOptions(selected) {
  const set = [base(), ...Object.keys(state.config.rates), ...COMMON_CURRENCIES];
  if (selected) set.unshift(selected);
  return [...new Set(set)].map((c) => `<option value="${esc(c)}" ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

function splitWeights(f) {
  const ids = peopleIds();
  if (isPair()) {
    const [a, b] = ids;
    if (f.mode === 'half') return { [a]: 50, [b]: 50 };
    if (f.mode === 'custom') return { [a]: f.pct, [b]: 100 - f.pct };
    return { [a]: f.mode === a ? 100 : 0, [b]: f.mode === b ? 100 : 0 };
  }
  return Object.fromEntries(ids.map((id) => [id, Math.max(0, Math.min(9, f.weights[id] || 0))]));
}

function previewText(f) {
  const ccy = f.currency;
  const amt = L.parseMoney(f.amount, L.currencyDigits(ccy));
  const w = splitWeights(f);
  const active = Object.values(w).filter((x) => x > 0);
  if (!active.length) return 'Niemand ausgewählt';
  let txt = `${active.length} von ${people().length} Personen`;
  if (amt > 0 && new Set(active).size === 1 && !isPair()) txt += ` · je ${L.formatMoney(Math.round(amt / active.length), ccy)}`;
  return txt;
}

function conversionText(f) {
  if (f.currency === base()) return '';
  const amt = L.parseMoney(f.amount, L.currencyDigits(f.currency));
  const r = parseRate(f.rate);
  if (!(amt > 0) || !(r > 0)) return '';
  return `≈ ${money(L.toBase(amt, f.currency, r, base()))}`;
}

function renderCapture(view) {
  if (!state.form) state.form = newForm();
  const f = state.form;
  const ids = peopleIds();
  const editing = !!state.editPath;
  const cats = state.config.categories.filter((c) => !c.archived || c.id === f.category);
  const foreign = f.currency !== base();
  let splitHtml;
  if (isPair()) {
    const [a, b] = ids;
    splitHtml = `<div class="seg">
      ${[['half', '50/50'], [a, `Nur ${pname(a)}`], [b, `Nur ${pname(b)}`], ['custom', 'Andere']].map(([m, t]) =>
        `<button type="button" data-action="mode" data-mode="${esc(m)}" class="${f.mode === m ? 'active' : ''}">${esc(t)}</button>`).join('')}
    </div>
    ${f.mode === 'custom' ? `
      <input type="range" id="pct" min="0" max="100" step="5" value="${Number(f.pct)}" aria-label="Anteil ${esc(pname(a))}">
      <div class="legend" id="pctLabel">${esc(pname(a))} ${Number(f.pct)} % · ${esc(pname(b))} ${100 - Number(f.pct)} %</div>` : ''}`;
  } else {
    splitHtml = `
    <div class="people">${ids.map((id) => {
      const w = Number(f.weights[id] || 0);
      return `<div class="person ${w > 0 ? 'on' : ''}">
        <button type="button" class="pname" data-action="togglePerson" data-id="${esc(id)}" aria-pressed="${w > 0}">${w > 0 ? '✓ ' : ''}${esc(pname(id))}</button>
        ${f.showWeights && w > 0 ? `<span class="stepper">
          <button type="button" data-action="weight" data-id="${esc(id)}" data-delta="-1" aria-label="weniger">−</button>
          <b>${w}×</b>
          <button type="button" data-action="weight" data-id="${esc(id)}" data-delta="1" aria-label="mehr">+</button></span>` : ''}
      </div>`;
    }).join('')}</div>
    <div class="row small">
      <button type="button" class="btn slim" data-action="allPeople" data-on="1">Alle</button>
      <button type="button" class="btn slim" data-action="allPeople" data-on="0">Keiner</button>
      <button type="button" class="btn slim ${f.showWeights ? 'activebtn' : ''}" data-action="toggleWeights">Gewichte</button>
    </div>
    <div class="legend" id="splitPreview">${esc(previewText(f))}</div>`;
  }
  view.innerHTML = `
  <form class="card" id="entryForm" autocomplete="off">
    ${editing ? '<h2>Buchung bearbeiten</h2>' : ''}
    <div class="amount">
      <input id="amount" inputmode="decimal" placeholder="0,00" value="${esc(f.amount)}" aria-label="Betrag">
      <select id="currency" aria-label="Währung">${currencyOptions(f.currency)}</select>
    </div>
    ${foreign ? `<div class="raterow">
      <span>Kurs: 1 ${esc(base())} =</span>
      <input type="text" id="rate" inputmode="decimal" value="${esc(f.rate)}" aria-label="Kurs">
      <span>${esc(f.currency)}</span>
      <button type="button" class="btn slim" data-action="fetchRate">Kurs holen</button>
    </div>
    <div class="legend" id="conv">${esc(conversionText(f))}</div>` : ''}
    <div class="chips" role="group" aria-label="Kategorie">
      ${cats.map((c) => `<button type="button" class="chip ${c.id === f.category ? 'active' : ''}" data-action="cat" data-id="${esc(c.id)}"><b>${esc(c.icon)}</b>${esc(c.name)}</button>`).join('')}
    </div>
    <input type="text" id="note" placeholder="Notiz (optional)" value="${esc(f.note)}" maxlength="300">
    <label class="field">Datum<input type="date" id="date" value="${esc(f.date)}"></label>
    <div class="legend">Bezahlt von</div>
    ${ids.length <= 4
      ? `<div class="seg">${ids.map((id) => `<button type="button" data-action="paid" data-id="${esc(id)}" class="${f.paid_by === id ? 'active' : ''}">${esc(pname(id))}</button>`).join('')}</div>`
      : `<select id="paidBy" aria-label="Bezahlt von">${ids.map((id) => `<option value="${esc(id)}" ${f.paid_by === id ? 'selected' : ''}>${esc(pname(id))}</option>`).join('')}</select>`}
    <div class="legend">${isPair() ? 'Aufteilung' : 'Für wen'}</div>
    ${splitHtml}
    <p class="error" id="formError"></p>
    <button class="btn primary" type="submit">${editing ? 'Änderung speichern' : 'Speichern'}</button>
    ${editing ? `<div class="row"><button class="btn" type="button" data-action="cancelEdit">Abbrechen</button>
      <button class="btn danger" type="button" data-action="deleteEntry">Löschen</button></div>` : ''}
  </form>`;
  if (!editing && !f.amount) $('#amount').focus();
}

function readFormInputs() {
  const f = state.form;
  if (!f || !$('#entryForm')) return;
  f.amount = $('#amount').value;
  f.note = $('#note').value;
  f.date = $('#date').value || today();
  if ($('#rate')) f.rate = $('#rate').value;
  if ($('#pct')) f.pct = Number($('#pct').value);
  if ($('#paidBy')) f.paid_by = $('#paidBy').value;
}

async function submitEntry() {
  readFormInputs();
  const f = state.form;
  const err = $('#formError');
  const digits = L.currencyDigits(f.currency);
  const amountMinor = L.parseMoney(f.amount, digits);
  if (!(amountMinor > 0)) { err.textContent = `Bitte einen gültigen Betrag eingeben${digits ? ', z. B. 12,50' : ' (ganze Zahl)'}.`; return; }
  if (!f.category) { err.textContent = 'Bitte eine Kategorie wählen.'; return; }
  const split = splitWeights(f);
  if (!Object.values(split).some((w) => w > 0)) { err.textContent = 'Bitte mindestens eine Person auswählen.'; return; }
  let amount = amountMinor;
  let original;
  if (f.currency !== base()) {
    const r = parseRate(f.rate);
    if (!(r > 0)) { err.textContent = `Bitte den Kurs eintragen (1 ${base()} = ? ${f.currency}).`; return; }
    amount = L.toBase(amountMinor, f.currency, r, base());
    if (!(amount > 0)) { err.textContent = 'Betrag ist nach Umrechnung 0.'; return; }
    original = { currency: f.currency, amount: amountMinor, rate: r };
  }
  const now = new Date().toISOString();
  const old = state.editPath && state.records.find((r) => r.path === state.editPath)?.entry;
  const path = state.editPath || newEntryPath(me());
  const entry = {
    schema: 2, type: 'expense', date: f.date, amount, category: f.category, note: f.note.trim().slice(0, 300),
    paid_by: f.paid_by, split,
    created_at: old?.created_at ?? now, created_by: old?.created_by ?? me(),
    ...(old ? { updated_at: now, updated_by: me() } : {}),
  };
  if (original) entry.original = original;
  // Erster Kurs für eine Währung wird als Vorgabe der Gruppe gemerkt.
  if (original && !state.config.rates[original.currency]) {
    const cfg = structuredClone(state.config);
    cfg.rates[original.currency] = original.rate;
    await state.st.addOutbox({ kind: 'config', config: cfg });
  }
  await queue({ kind: 'put', path, entry });
  const wasEdit = !!state.editPath;
  state.editPath = null;
  state.form = newForm(null, { date: f.date, paid_by: f.paid_by, currency: f.currency, rate: f.rate });
  toast(`${wasEdit ? 'Geändert' : 'Gespeichert'}: ${original ? L.formatMoney(original.amount, original.currency) : money(amount)} ${cat(entry.category).name}`);
  if (wasEdit) state.tab = 'list';
  render();
}

// --- Liste ---

function splitLabel(e) {
  const ids = peopleIds();
  const w = ids.map((id) => e.split[id] || 0);
  const on = w.filter((x) => x > 0);
  if (isPair()) {
    const m = pairMode(e.split);
    return m === 'half' ? '50/50' : m === 'custom' ? w.join('/') : `nur ${pname(m)}`;
  }
  if (on.length === 1) return `nur ${pname(ids[w.findIndex((x) => x > 0)])}`;
  if (on.length === ids.length && new Set(on).size === 1) return 'alle';
  return `${on.length} Pers.${new Set(on).size > 1 ? ', gewichtet' : ''}`;
}

function renderList(view) {
  const q = state.filter.toLowerCase();
  const rows = state.records
    .filter((r) => L.monthKey(r.entry.date) === state.month)
    .filter((r) => !q || `${r.entry.note} ${cat(r.entry.category).name} ${pname(r.entry.paid_by)}`.toLowerCase().includes(q))
    .sort((x, y) => y.entry.date.localeCompare(x.entry.date) || (y.entry.created_at || '').localeCompare(x.entry.created_at || ''));
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.entry.date)) byDay.set(r.entry.date, []);
    byDay.get(r.entry.date).push(r);
  }
  const item = (r) => {
    const e = r.entry;
    const pend = r.pending ? '<span class="pend">⏳ wartet auf Sync</span>' : '';
    if (e.type === 'settlement') {
      const to = Object.keys(e.split).find((k) => e.split[k] > 0);
      return `<button type="button" class="item settle" data-action="edit" data-path="${esc(r.path)}">
        <span class="ic">⇄</span><span class="tx"><div>Ausgleich: ${esc(pname(e.paid_by))} → ${esc(pname(to))}</div>${pend}</span>
        <span class="am">${esc(money(e.amount))}</span></button>`;
    }
    const c = cat(e.category);
    const main = e.original ? L.formatMoney(e.original.amount, e.original.currency) : money(e.amount);
    return `<button type="button" class="item" data-action="edit" data-path="${esc(r.path)}">
      <span class="ic">${esc(c.icon)}</span>
      <span class="tx"><div>${esc(e.note || c.name)}</div><small>${esc(pname(e.paid_by))} bezahlt · ${esc(splitLabel(e))}</small> ${pend}</span>
      <span class="am">${esc(main)}${e.original ? `<small>≈ ${esc(money(e.amount))}</small>` : ''}</span></button>`;
  };
  const monthSum = L.expensesOnly(rows.map((r) => r.entry)).reduce((s, e) => s + e.amount, 0);
  view.innerHTML = `${monthNav()}
    <input type="search" id="filter" placeholder="Suchen (Notiz, Kategorie, Person)" value="${esc(state.filter)}">
    ${rows.length ? `<p class="hint">${rows.length} Buchungen · Ausgaben ${esc(money(monthSum))}</p>` : ''}
    ${rows.length ? [...byDay].map(([d, rs]) => `<div class="day"><span>${esc(dayFmt.format(asDate(d)))}</span></div>${rs.map(item).join('')}`).join('')
      : '<div class="empty">Keine Buchungen in diesem Monat.</div>'}`;
}

// --- Saldo ---

function renderBalance(view) {
  const ids = peopleIds();
  const bal = L.balances(entries(), ids);
  const plan = L.settleUp(bal);
  const paid = Object.fromEntries(ids.map((id) => [id, 0]));
  const owed = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const e of L.expensesOnly(entries())) {
    if (e.paid_by in paid) paid[e.paid_by] += e.amount;
    const sh = L.shares(e, ids);
    for (const id of ids) owed[id] += sh[id];
  }
  const mine = bal[me()] || 0;
  const head = !plan.length
    ? '<div class="big">Ausgeglichen ✓</div><div class="sub">Niemand schuldet etwas.</div>'
    : mine > 0 ? `<div class="sub">Du bekommst</div><div class="big">${esc(money(mine))}</div>`
      : mine < 0 ? `<div class="sub">Du schuldest</div><div class="big">${esc(money(-mine))}</div>`
        : '<div class="sub">Dein Saldo ist ausgeglichen.</div><div class="big">0 ✓</div>';
  const settlements = state.records.filter((r) => r.entry.type === 'settlement')
    .sort((x, y) => y.entry.date.localeCompare(x.entry.date)).slice(0, 8);
  view.innerHTML = `
  <div class="card">${head}</div>
  ${plan.length ? `<div class="card">
    <h2>So wird ausgeglichen (${plan.length} ${plan.length === 1 ? 'Zahlung' : 'Zahlungen'})</h2>
    ${plan.map((t, i) => `<div class="transfer ${t.from === me() || t.to === me() ? 'mine' : ''}">
      <div><b>${esc(pname(t.from))}</b> → <b>${esc(pname(t.to))}</b></div>
      <input type="text" inputmode="decimal" class="tamount" id="t${i}" value="${esc((t.amount / 10 ** L.currencyDigits(base())).toFixed(L.currencyDigits(base())).replace('.', ','))}" aria-label="Betrag">
      <button type="button" class="btn slim primary" data-action="settle" data-from="${esc(t.from)}" data-to="${esc(t.to)}" data-input="t${i}">Bezahlt</button>
    </div>`).join('')}
    <p class="hint">„Bezahlt“ bucht die Überweisung als Ausgleich. Teilbeträge sind möglich.</p>
  </div>` : ''}
  <div class="card">
    <h2>Salden</h2>
    <table class="kv">
      <tr><td></td><td class="th">bezahlt</td><td class="th">Anteil</td><td class="th">Saldo</td></tr>
      ${ids.map((id) => `<tr class="${id === me() ? 'me' : ''}"><td>${esc(pname(id))}</td><td>${esc(money(paid[id]))}</td><td>${esc(money(owed[id]))}</td>
        <td class="${bal[id] > 0 ? 'pos' : bal[id] < 0 ? 'neg' : ''}">${esc(L.formatMoney(bal[id], base()).replace(/^(?=\d)/, bal[id] > 0 ? '+' : ''))}</td></tr>`).join('')}
    </table>
    <p class="hint">Saldo = bezahlt − Anteil, Ausgleiche eingerechnet. Plus = bekommt Geld.</p>
  </div>
  ${settlements.length ? `<div class="card"><h2>Letzte Ausgleiche</h2>
    <table class="kv">${settlements.map((r) => {
      const to = Object.keys(r.entry.split).find((k) => r.entry.split[k] > 0);
      return `<tr><td>${esc(dayFmt.format(asDate(r.entry.date)))}: ${esc(pname(r.entry.paid_by))} → ${esc(pname(to))}</td><td>${esc(money(r.entry.amount))}</td></tr>`;
    }).join('')}</table></div>` : ''}`;
}

async function settle(from, to, inputId) {
  const amount = L.parseMoney($(`#${inputId}`).value, L.currencyDigits(base()));
  if (!(amount > 0)) { toast('Bitte einen gültigen Betrag eingeben.'); return; }
  if (!confirm(`${pname(from)} hat ${money(amount)} an ${pname(to)} gezahlt. Als Ausgleich buchen?`)) return;
  const now = new Date().toISOString();
  await queue({
    kind: 'put', path: newEntryPath(me()), entry: {
      schema: 2, type: 'settlement', date: today(), amount, category: null, note: 'Ausgleich',
      paid_by: from, split: { [to]: 1 }, created_at: now, created_by: me(),
    },
  });
  toast('Ausgleich gebucht');
  render();
}

// --- Auswertung ---

function renderStats(view) {
  const ids = peopleIds();
  const opts = state.statsMode === 'mine' ? { personId: me(), peopleIds: ids } : {};
  const cats = L.categoryTotals(entries(), state.month, opts);
  const total = cats.reduce((s, c) => s + c.cents, 0);
  const trend = L.monthlyTotals(entries(), state.month, 12, opts);
  const prev = trend[10].cents;
  const nonZero = trend.filter((t) => t.cents > 0);
  const avg = nonZero.length ? Math.round(nonZero.reduce((s, t) => s + t.cents, 0) / nonZero.length) : 0;
  const maxCat = cats[0]?.cents || 1;
  const maxT = Math.max(1, ...trend.map((t) => t.cents));
  const short = (c) => money(c).replace(/,\d+(?=\s?\D*$)/, '');
  view.innerHTML = `${monthNav()}
  <div class="seg">
    <button type="button" data-action="statsMode" data-mode="all" class="${state.statsMode === 'all' ? 'active' : ''}">${isPair() ? 'Haushalt gesamt' : 'Gruppe gesamt'}</button>
    <button type="button" data-action="statsMode" data-mode="mine" class="${state.statsMode === 'mine' ? 'active' : ''}">Mein Anteil</button>
  </div>
  <div class="card">
    <div class="sub">Ausgaben ${esc(monthLabel(state.month))}</div>
    <div class="big">${esc(money(total))}</div>
    <div class="hint">Vormonat ${esc(money(prev))} · Ø ${esc(money(avg))} je Monat mit Ausgaben (12 Monate)</div>
  </div>
  <div class="card">
    <h2>Nach Kategorie</h2>
    ${cats.length ? cats.map((c) => {
      const k = cat(c.category);
      const pct = total ? Math.round((c.cents / total) * 100) : 0;
      return `<div class="cat"><div class="lbl"><span>${esc(k.icon)} ${esc(k.name)} <small class="hint">${pct} %</small></span><span>${esc(money(c.cents))}</span></div>
        <div class="track"><div class="fill" style="width:${Number((c.cents / maxCat) * 100).toFixed(2)}%"></div></div></div>`;
    }).join('') : '<div class="empty">Keine Ausgaben in diesem Monat.</div>'}
  </div>
  <div class="card">
    <h2>Verlauf 12 Monate</h2>
    <div class="trend" role="list">
      ${trend.map((t) => {
        const h = Number((t.cents / maxT) * 100).toFixed(2);
        const sel = t.month === state.month;
        return `<button type="button" role="listitem" class="${sel ? 'sel' : ''}" data-action="pickMonth" data-month="${esc(t.month)}"
          title="${esc(monthLabel(t.month))}: ${esc(money(t.cents))}" aria-label="${esc(monthLabel(t.month))}: ${esc(money(t.cents))}">
          ${sel ? `<span class="v" style="bottom:calc(${h}% + 4px)">${esc(short(t.cents))}</span>` : ''}
          <span class="b" style="height:${h}%"></span></button>`;
      }).join('')}
    </div>
    <div class="trend-axis">${trend.map((t) => `<span>${esc(monthShort.format(asDate(`${t.month}-01`)))}</span>`).join('')}</div>
    <p class="hint">Balken antippen, um den Monat zu wählen.</p>
  </div>`;
}

// --- Gruppen ---

function renderGroups(view) {
  const inv = state.invite;
  const init = state.pendingInit;
  view.innerHTML = `
  ${inv ? `<div class="card invite">
    <h2>Einladung</h2>
    <div class="big small">${esc(inv.label || inv.repo)}</div>
    <p class="hint">Repo ${esc(inv.owner)}/${esc(inv.repo)}. Mit dem Beitritt speichert dieses Gerät den Gruppen-Schlüssel.</p>
    <button class="btn primary" type="button" data-action="joinInvite">Gruppe beitreten</button>
    <button class="btn" type="button" data-action="dismissInvite">Abbrechen</button>
  </div>` : ''}
  ${init ? initForm() : ''}
  <div class="card">
    <h2>Meine Gruppen</h2>
    ${state.groups.length ? state.groups.map((g) => `
      <button type="button" class="item ${g.id === state.group?.id ? 'settle' : ''}" data-action="switchGroup" data-id="${esc(g.id)}">
        <span class="ic">${g.id === state.group?.id ? '●' : '○'}</span>
        <span class="tx"><div>${esc(g.label || g.repo)}</div><small>${esc(g.owner)}/${esc(g.repo)}${g.via === 'invite' ? ' · per Einladung' : ''}</small></span>
      </button>`).join('') : '<p class="hint">Noch keine Gruppe auf diesem Gerät.</p>'}
  </div>
  <p class="error">${esc(state.msg)}</p>
  <details class="card" ${state.groups.length || inv ? '' : 'open'}>
    <summary><h2>Gruppe mit eigenem Token verbinden</h2></summary>
    <form id="connectForm" autocomplete="off">
      <label class="field">Name der Gruppe auf diesem Gerät<input type="text" id="glabel" maxlength="60" placeholder="z. B. Haushalt"></label>
      <label class="field">GitHub-Organisation<input type="text" id="owner" placeholder="z. B. meine-organisation" autocapitalize="none"></label>
      <label class="field">Daten-Repo<input type="text" id="repo" placeholder="z. B. haushalt-daten" autocapitalize="none"></label>
      <label class="field">Token<input type="password" id="token" placeholder="github_pat_…" autocapitalize="none"></label>
      <p class="hint">Fine-grained Token, nur für dieses Repo, „Contents: Read and write“. Ein leeres Repo wird anschließend eingerichtet.</p>
      <button class="btn primary" type="submit">Verbinden</button>
    </form>
  </details>
  <details class="card">
    <summary><h2>Einladungslink einfügen</h2></summary>
    <form id="pasteInviteForm" autocomplete="off">
      <input type="text" id="inviteText" placeholder="https://…#join=…" autocapitalize="none">
      <button class="btn" type="submit">Link prüfen</button>
    </form>
  </details>`;
}

function initForm() {
  return `<form class="card" id="initForm">
    <h2>Neues Daten-Repo einrichten</h2>
    <p class="hint">Das Repo ist leer. Einmalig einrichten – das macht nur eine Person.</p>
    <label class="field">Name der Gruppe<input type="text" id="iname" maxlength="60" required placeholder="z. B. Reise 2027"></label>
    <label class="field">Art<select id="ipreset"><option value="haushalt">Haushalt (Kategorien für Alltag)</option><option value="reise">Reise / Veranstaltung</option></select></label>
    <label class="field">Abrechnungswährung<select id="icur">${[...new Set(['EUR', ...COMMON_CURRENCIES])].map((c) => `<option ${c === 'EUR' ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label class="field">Dein Name<input type="text" id="n1" maxlength="60" required></label>
    <label class="field">Weitere Personen (optional, mit Komma getrennt)<input type="text" id="nOthers" placeholder="Sam, Ben, Carla"></label>
    <p class="hint">Weitere Personen können sich auch selbst eintragen, wenn sie über den Einladungslink beitreten.</p>
    <button class="btn primary" type="submit">Einrichten</button>
  </form>`;
}

async function connectGroup({ label, owner, repo, token, via }) {
  state.msg = '';
  if (!validConnection({ owner, repo, token })) {
    state.msg = 'Organisation, Repo oder Token haben ein ungültiges Format.';
    return render();
  }
  const existing = await findByRepo(owner, repo);
  const group = existing
    ? { ...existing, token, via, label: label || existing.label }
    : { id: newGroupId(), label: label || repo, owner, repo, token, me: null, via, added_at: new Date().toISOString() };
  const st = groupStore(group.id);
  try {
    const gh = clientFor(group);
    await gh.ensureBranch();
    const res = await pull(gh, st);
    await upsertGroup(group);
    await setActiveId(group.id);
    state.invite = null;
    state.form = null;
    state.editPath = null;
    await loadLocal();
    if (!res.hasConfig) {
      state.pendingInit = { groupId: group.id };
      state.tab = 'groups';
    } else {
      if (state.config && !state.config.name && label) { /* Label bleibt lokal */ }
      if (state.config?.name && !label && !existing) await upsertGroup({ ...group, label: state.config.name });
      await loadLocal();
      state.tab = ready() ? 'capture' : 'settings';
      toast(`Verbunden · ${state.records.length} Buchungen`);
      if (res.rejected.length) toast(`${res.rejected.length} ungültige Datei(en) ignoriert.`);
    }
  } catch (err) {
    state.msg = err instanceof GitHubError
      ? (err.status === 404 ? 'Repo nicht gefunden – Name prüfen, oder der Token hat keinen Zugriff darauf.'
        : err.isAuth ? 'Token ungültig, abgelaufen oder ohne Berechtigung.' : `GitHub-Fehler: ${err.message}`)
      : err.name === 'TypeError' ? 'Keine Verbindung zu GitHub (offline?).' : err.message;
  }
  render();
}

async function doInit() {
  const name = $('#iname').value.trim();
  const n1 = $('#n1').value.trim();
  const others = $('#nOthers').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!name || !n1) return;
  const all = [n1, ...others].map((n) => n.slice(0, 60));
  try {
    const config = await initRepo(clientFor(state.group), state.st, {
      name, currency: $('#icur').value, preset: $('#ipreset').value, people: all,
    });
    await upsertGroup({ ...state.group, me: 'p1', label: config.name });
    state.pendingInit = null;
    await loadLocal();
    toast('Eingerichtet – los geht’s');
    state.tab = 'capture';
  } catch (err) {
    state.msg = `Einrichten fehlgeschlagen: ${err.message}`;
  }
  render();
}

// --- Setup der aktiven Gruppe ---

function renderSettings(view) {
  const g = state.group;
  const c = state.config;
  if (!c) {
    view.innerHTML = `<div class="card"><p>Für diese Gruppe sind noch keine Daten geladen.</p>
      <button class="btn primary" type="button" data-action="sync">Jetzt synchronisieren</button></div>`;
    return;
  }
  const rates = Object.entries(c.rates);
  view.innerHTML = `
  <div class="card">
    <h2>Wer bist du in „${esc(g.label)}“?</h2>
    <select id="meSelect" aria-label="Ich bin">
      <option value="">– bitte wählen –</option>
      ${people().map((p) => `<option value="${esc(p.id)}" ${me() === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
    </select>
    <form id="addMeForm" class="row" style="margin-top:8px">
      <input type="text" id="newMe" maxlength="60" placeholder="Nicht in der Liste? Name">
      <button class="btn slim" type="submit">Mich hinzufügen</button>
    </form>
    ${!ready() ? '<p class="error">Bitte auswählen oder hinzufügen.</p>' : ''}
  </div>
  <div class="card">
    <h2>Einladen</h2>
    <p class="hint">Der Link enthält den Token dieses Geräts. Wer ihn hat, kann diese Gruppe lesen und ändern –
      nichts sonst. Für Gruppen einen eigenen Token nur für dieses Repo mit Ablaufdatum verwenden; bei Verdacht
      den Token auf GitHub widerrufen und einen neuen Link verschicken.</p>
    <button class="btn primary" type="button" data-action="shareInvite">Einladungslink teilen</button>
    <input type="text" id="inviteOut" readonly hidden>
  </div>
  <form class="card" id="configForm">
    <h2>Personen</h2>
    ${people().map((p) => `<input type="text" class="pedit" data-person="${esc(p.id)}" value="${esc(p.name)}" maxlength="60" aria-label="Name">`).join('')}
    <button class="btn" type="button" data-action="addPerson">+ Person</button>
    <h2 style="margin-top:18px">Wechselkurse <small class="hint">1 ${esc(c.currency)} = …</small></h2>
    <div id="rateList">${rates.map(([k, v]) => rateRow(k, v)).join('')}</div>
    <button class="btn" type="button" data-action="addRate">+ Währung</button>
    <button class="btn" type="button" data-action="refreshRates" ${rates.length ? '' : 'disabled'}>Alle Kurse aktualisieren (EZB)</button>
    <p class="hint">Neue Buchungen übernehmen diese Kurse als Vorschlag; bestehende Buchungen behalten ihren Kurs.</p>
    <h2 style="margin-top:18px">Kategorien</h2>
    <div id="catList">${c.categories.map((k) => catRow(k)).join('')}</div>
    <button class="btn" type="button" data-action="addCat">+ Kategorie</button>
    <button class="btn primary" type="submit">Personen, Kurse & Kategorien speichern</button>
    <p class="hint">Personen und Kategorien werden nie gelöscht, nur umbenannt bzw. ausgeblendet, damit alte Buchungen stimmen.</p>
  </form>
  <div class="card">
    <h2>Daten</h2>
    <table class="kv">
      <tr><td>Gruppe</td><td>${esc(c.name || g.label)}</td></tr>
      <tr><td>Repo</td><td>${esc(g.owner)}/${esc(g.repo)}</td></tr>
      <tr><td>Abrechnungswährung</td><td>${esc(c.currency)}</td></tr>
      <tr><td>Buchungen</td><td>${state.records.length}</td></tr>
      <tr><td>Warten auf Sync</td><td>${state.outboxCount}</td></tr>
      <tr><td>Ungültige Dateien</td><td>${state.rejected.length}</td></tr>
      <tr><td>Letzter Sync</td><td id="lastSync">–</td></tr>
      <tr><td>App-Version</td><td>${APP_VERSION}</td></tr>
    </table>
    ${state.rejected.length ? `<details><summary class="hint">Ignorierte Dateien anzeigen</summary>
      <ul class="hint">${state.rejected.slice(0, 50).map((r) => `<li>${esc(r.path)}: ${esc(r.reason)}</li>`).join('')}</ul></details>` : ''}
    <button class="btn" type="button" data-action="sync">Jetzt synchronisieren</button>
    <button class="btn" type="button" data-action="csv">CSV exportieren</button>
    <button class="btn" type="button" data-action="backup">Backup herunterladen (JSON)</button>
    <button class="btn danger" type="button" data-action="removeGroup">Gruppe von diesem Gerät entfernen</button>
  </div>`;
  state.st.get('lastSync').then((t) => { const el = $('#lastSync'); if (el && t) el.textContent = new Date(t).toLocaleString('de-DE'); });
}

function catRow(k) {
  return `<div class="catedit ${k.archived ? 'archived' : ''}" data-cat="${esc(k.id)}">
    <input type="text" class="icon" value="${esc(k.icon)}" maxlength="8" aria-label="Symbol">
    <input type="text" class="name" value="${esc(k.name)}" maxlength="60" aria-label="Name">
    <label><input type="checkbox" class="arch" ${k.archived ? 'checked' : ''}> aus</label>
  </div>`;
}

function rateRow(cur, value) {
  return `<div class="rateedit">
    <input type="text" class="rcur" value="${esc(cur)}" maxlength="3" placeholder="JPY" autocapitalize="characters" aria-label="Währung">
    <input type="text" class="rval" value="${value ? esc(rateFmt(value)) : ''}" inputmode="decimal" placeholder="162,5" aria-label="Kurs">
  </div>`;
}

function slug(name) {
  return name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'kategorie';
}

async function saveConfig() {
  const cfg = structuredClone(state.config);
  for (const inp of $$('.pedit')) {
    const v = inp.value.trim().slice(0, 60);
    const p = cfg.people.find((x) => x.id === inp.dataset.person);
    if (p && v) p.name = v;
    if (!p && v) cfg.people.push({ id: nextPersonId(cfg), name: v });
  }
  const used = new Set(cfg.categories.map((c) => c.id)); // IDs nie wiederverwenden
  cfg.categories = $$('#catList .catedit').map((row) => {
    const name = $('.name', row).value.trim();
    let id = row.dataset.cat;
    if (!id && name) {
      id = slug(name);
      while (used.has(id)) id += '-2';
      used.add(id);
    }
    return { id, icon: $('.icon', row).value.trim() || '•', name: name || id, archived: $('.arch', row).checked };
  }).filter((k) => k.id && k.name);
  const rates = {};
  for (const row of $$('#rateList .rateedit')) {
    const cur = $('.rcur', row).value.trim().toUpperCase();
    const v = parseRate($('.rval', row).value);
    if (!cur) continue;
    if (!CUR_RE.test(cur) || !(v > 0)) { toast(`Kurs für „${cur}“ ungültig`); return; }
    if (cur !== cfg.currency) rates[cur] = v;
  }
  cfg.rates = rates;
  try { validateConfig(cfg); } catch (e) { toast(`Ungültig: ${e.message}`); return; }
  await queue({ kind: 'config', config: cfg });
  toast('Einstellungen gespeichert');
  render();
}

async function addMe(name) {
  const n = name.trim().slice(0, 60);
  if (!n) return;
  const cfg = structuredClone(state.config);
  const existing = cfg.people.find((p) => p.name.toLowerCase() === n.toLowerCase());
  const pid = existing ? existing.id : nextPersonId(cfg);
  if (!existing) {
    cfg.people.push({ id: pid, name: n });
    await state.st.addOutbox({ kind: 'config', config: cfg });
  }
  await upsertGroup({ ...state.group, me: pid });
  await loadLocal();
  scheduleSync(300);
  state.form = null;
  toast(existing ? `Du bist ${n}` : `${n} hinzugefügt`);
  state.tab = 'capture';
  render();
}

async function refreshRates() {
  const rows = $$('#rateList .rateedit');
  let ok = 0;
  for (const row of rows) {
    const cur = $('.rcur', row).value.trim().toUpperCase();
    if (!CUR_RE.test(cur)) continue;
    try {
      const { rate } = await fetchRate(base(), cur);
      $('.rval', row).value = rateFmt(rate);
      ok++;
    } catch { /* einzelne Währung nicht verfügbar */ }
  }
  toast(ok ? `${ok} Kurs(e) aktualisiert – noch speichern` : 'Keine Kurse abrufbar (offline?)');
}

async function shareInvite() {
  const link = makeInviteLink(location.href, state.group);
  const out = $('#inviteOut');
  try {
    if (navigator.share) {
      await navigator.share({ title: `Einladung: ${state.group.label}`, text: `Abrechnungsgruppe „${state.group.label}“`, url: link });
      return;
    }
  } catch (e) {
    if (e?.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(link);
    toast('Link kopiert');
  } catch {
    out.hidden = false;
    out.value = link;
    out.select();
    toast('Link markiert – bitte kopieren');
  }
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const fileSlug = () => slug(state.group?.label || 'gruppe');

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

async function switchGroup(id) {
  await setActiveId(id);
  state.form = null;
  state.editPath = null;
  state.filter = '';
  state.sync = { status: 'idle' };
  state.pendingInit = null;
  await loadLocal();
  state.tab = ready() ? 'capture' : 'settings';
  render();
  scheduleSync(0);
}

// ---------- Ereignisse ----------

document.addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-tab], [data-action]');
  if (!t) return;
  if (t.dataset.tab) {
    if (state.tab === 'capture') readFormInputs();
    if (t.dataset.tab !== 'capture' && state.editPath) { state.editPath = null; state.form = null; }
    state.tab = t.dataset.tab;
    render();
    return;
  }
  const a = t.dataset.action;
  const f = state.form;
  switch (a) {
    case 'cat': case 'paid': case 'mode': case 'togglePerson': case 'weight': case 'allPeople': case 'toggleWeights':
      readFormInputs();
      if (a === 'cat') f.category = t.dataset.id;
      if (a === 'paid') f.paid_by = t.dataset.id;
      if (a === 'mode') f.mode = t.dataset.mode;
      if (a === 'togglePerson') f.weights[t.dataset.id] = f.weights[t.dataset.id] > 0 ? 0 : 1;
      if (a === 'weight') f.weights[t.dataset.id] = Math.max(1, Math.min(9, (f.weights[t.dataset.id] || 1) + Number(t.dataset.delta)));
      if (a === 'allPeople') for (const id of peopleIds()) f.weights[id] = t.dataset.on === '1' ? 1 : 0;
      if (a === 'toggleWeights') {
        f.showWeights = !f.showWeights;
        if (!f.showWeights) for (const id of peopleIds()) if (f.weights[id] > 0) f.weights[id] = 1;
      }
      render();
      break;
    case 'fetchRate':
      readFormInputs();
      try {
        const { rate, date } = await fetchRate(base(), f.currency);
        f.rate = rateFmt(rate);
        toast(`EZB-Kurs vom ${date}`);
      } catch (e) { toast(`${e.message} (offline?) – bitte von Hand eintragen`); }
      render();
      break;
    case 'month': state.month = L.shiftMonth(state.month, Number(t.dataset.delta)); render(); break;
    case 'pickMonth': state.month = t.dataset.month; render(); break;
    case 'statsMode': state.statsMode = t.dataset.mode; render(); break;
    case 'edit': {
      const r = state.records.find((x) => x.path === t.dataset.path);
      if (!r) return;
      if (r.entry.type === 'settlement') {
        if (confirm(`Ausgleich über ${money(r.entry.amount)} löschen?`)) {
          await queue({ kind: 'delete', path: r.path });
          toast('Ausgleich gelöscht');
          render();
        }
        return;
      }
      state.editPath = r.path;
      state.form = newForm(r.entry);
      state.tab = 'capture';
      render();
      break;
    }
    case 'cancelEdit': state.editPath = null; state.form = null; state.tab = 'list'; render(); break;
    case 'deleteEntry':
      if (!confirm('Diese Buchung löschen?')) return;
      await queue({ kind: 'delete', path: state.editPath });
      state.editPath = null; state.form = null; state.tab = 'list';
      toast('Gelöscht');
      render();
      break;
    case 'settle': await settle(t.dataset.from, t.dataset.to, t.dataset.input); break;
    case 'sync': readFormInputs(); scheduleSync(0); break;
    case 'switchGroup': await switchGroup(t.dataset.id); break;
    case 'joinInvite': await connectGroup({ ...state.invite, via: 'invite' }); break;
    case 'dismissInvite': state.invite = null; render(); break;
    case 'shareInvite': await shareInvite(); break;
    case 'addPerson': {
      const inp = document.createElement('input');
      Object.assign(inp, { type: 'text', className: 'pedit', maxLength: 60, placeholder: 'Name' });
      t.before(inp);
      inp.focus();
      break;
    }
    case 'addRate': {
      const div = document.createElement('div');
      div.innerHTML = rateRow('', null);
      $('#rateList').appendChild(div.firstElementChild);
      $('#rateList .rateedit:last-child .rcur').focus();
      break;
    }
    case 'refreshRates': await refreshRates(); break;
    case 'addCat': {
      const div = document.createElement('div');
      div.innerHTML = catRow({ id: '', icon: '•', name: '', archived: false });
      $('#catList').appendChild(div.firstElementChild);
      $('#catList .catedit:last-child .name').focus();
      break;
    }
    case 'csv':
      download(`${fileSlug()}-${today()}.csv`, `﻿${L.toCsv(entries(), people(), state.config.categories, base())}`, 'text/csv;charset=utf-8');
      break;
    case 'backup':
      download(`${fileSlug()}-backup-${today()}.json`, await backupJson(state.st, state.group), 'application/json');
      break;
    case 'removeGroup': {
      const warn = state.outboxCount ? `\n\nAchtung: ${state.outboxCount} Änderungen sind noch nicht synchronisiert und gehen verloren!` : '';
      if (!confirm(`„${state.group.label}“ mit Token und lokalen Daten von diesem Gerät entfernen? Das Repo bleibt unverändert.${warn}`)) return;
      await removeGroup(state.group.id);
      state.form = null;
      await loadLocal();
      state.tab = state.group ? 'capture' : 'groups';
      render();
      break;
    }
    default: break;
  }
});

document.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const id = ev.target.id;
  if (id === 'entryForm') submitEntry();
  if (id === 'initForm') doInit();
  if (id === 'configForm') saveConfig();
  if (id === 'addMeForm') addMe($('#newMe').value);
  if (id === 'connectForm') {
    connectGroup({
      label: $('#glabel').value.trim().slice(0, 60), owner: $('#owner').value.trim(),
      repo: $('#repo').value.trim(), token: $('#token').value.trim(), via: 'token',
    });
  }
  if (id === 'pasteInviteForm') {
    const text = $('#inviteText').value.trim();
    const inv = parseInvite(text.slice(text.indexOf('#')));
    if (inv) { state.invite = inv; state.msg = ''; } else state.msg = 'Das ist kein gültiger Einladungslink.';
    render();
  }
});

document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (t.id === 'currency') {
    readFormInputs();
    state.form.currency = t.value;
    state.form.rate = t.value !== base() && state.config.rates[t.value] ? rateFmt(state.config.rates[t.value]) : '';
    render();
  }
  if (t.id === 'meSelect' && t.value) {
    await upsertGroup({ ...state.group, me: t.value });
    await loadLocal();
    state.form = null;
    render();
  }
});

document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.id === 'pct') {
    const [a, b] = peopleIds();
    const v = Number(t.value);
    state.form.pct = v;
    $('#pctLabel').textContent = `${pname(a)} ${v} % · ${pname(b)} ${100 - v} %`;
  }
  if ((t.id === 'amount' || t.id === 'rate') && state.form) {
    readFormInputs();
    if ($('#conv')) $('#conv').textContent = conversionText(state.form);
    if ($('#splitPreview')) $('#splitPreview').textContent = previewText(state.form);
  }
  if (t.id === 'filter') {
    state.filter = t.value;
    const pos = t.selectionStart;
    render();
    const fi = $('#filter');
    fi.focus();
    fi.setSelectionRange(pos, pos);
  }
});

$('#title').addEventListener('click', () => {
  if (state.tab === 'capture') readFormInputs();
  state.tab = 'groups';
  render();
});

window.addEventListener('online', () => scheduleSync(0));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(0); });
setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 5 * 60 * 1000);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service Worker:', e));
}

(async function start() {
  await migrateV1();
  // Einladungslink: Schlüssel sofort aus der Adresszeile und dem Verlauf entfernen.
  if (location.hash.startsWith('#join=')) {
    state.invite = parseInvite(location.hash);
    history.replaceState(null, '', location.pathname + location.search);
    if (!state.invite) state.msg = 'Der Einladungslink ist ungültig.';
  }
  await loadLocal();
  if (state.invite || !state.group) state.tab = 'groups';
  else if (!ready()) state.tab = 'settings';
  render();
  if (state.group) scheduleSync(0);
})();

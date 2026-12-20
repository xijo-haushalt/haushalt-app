// Strenge Prüfung aller Daten, die aus einem Repo gelesen werden.
//
// Sicherheitsgrund: In einer Gruppe kann jede Person mit dem Gruppen-Token beliebige Dateien
// schreiben. Alles, was nicht exakt dem Schema entspricht, wird verworfen, und es werden
// nur bekannte Felder mit geprüften Typen weitergereicht. Unbekannte Felder fallen weg.
// Zusammen mit der Content Security Policy in index.html und dem Escaping in app.js
// verhindert das, dass präparierte Dateien Code auf anderen Geräten ausführen.

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const CUR_RE = /^[A-Z]{3}$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const MAX_PEOPLE = 50;
const MAX_CATEGORIES = 100;

export class ValidationError extends Error {
  constructor(msg) { super(msg); this.name = 'ValidationError'; }
}
const fail = (m) => { throw new ValidationError(m); };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function str(v, field, max, { required = false } = {}) {
  if (v === undefined || v === null || v === '') return required ? fail(`${field} fehlt`) : '';
  if (typeof v !== 'string') fail(`${field} ist kein Text`);
  if (v.length > max) fail(`${field} zu lang`);
  // Steuerzeichen raus (außer normalen Leerzeichen)
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ');
}

function int(v, field, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) fail(`${field} ungültig`);
  return v;
}

function id(v, field) {
  if (typeof v !== 'string' || !ID_RE.test(v)) fail(`${field} ungültig`);
  return v;
}

function rate(v, field) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1e7) fail(`${field} ungültig`);
  return v;
}

function iso(v, field) {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !ISO_RE.test(v)) fail(`${field} ungültig`);
  return v;
}

export function validateConfig(raw) {
  if (!isObj(raw)) fail('config.json ist kein Objekt');
  const schema = raw.schema === undefined ? 1 : int(raw.schema, 'schema', 1, 2);
  const currency = raw.currency === undefined ? 'EUR' : raw.currency;
  if (typeof currency !== 'string' || !CUR_RE.test(currency)) fail('currency ungültig');

  if (!Array.isArray(raw.people) || raw.people.length < 1 || raw.people.length > MAX_PEOPLE) fail('people ungültig');
  const seenP = new Set();
  const people = raw.people.map((p, i) => {
    if (!isObj(p)) fail(`people[${i}] ungültig`);
    const pid = id(p.id, `people[${i}].id`);
    if (seenP.has(pid)) fail(`Person ${pid} doppelt`);
    seenP.add(pid);
    return { id: pid, name: str(p.name, `people[${i}].name`, 60, { required: true }) };
  });

  if (!Array.isArray(raw.categories) || raw.categories.length > MAX_CATEGORIES) fail('categories ungültig');
  const seenC = new Set();
  const categories = raw.categories.map((c, i) => {
    if (!isObj(c)) fail(`categories[${i}] ungültig`);
    const cid = id(c.id, `categories[${i}].id`);
    if (seenC.has(cid)) fail(`Kategorie ${cid} doppelt`);
    seenC.add(cid);
    return {
      id: cid,
      icon: str(c.icon, `categories[${i}].icon`, 8) || '•',
      name: str(c.name, `categories[${i}].name`, 60, { required: true }),
      archived: c.archived === true,
    };
  });

  const rates = {};
  if (raw.rates !== undefined) {
    if (!isObj(raw.rates) || Object.keys(raw.rates).length > 60) fail('rates ungültig');
    for (const [k, v] of Object.entries(raw.rates)) {
      if (!CUR_RE.test(k)) fail('rates: Währungscode ungültig');
      rates[k] = rate(v, `rates.${k}`);
    }
  }

  // Verschlüsselung ist vorbereitet, aber nicht aktiv: nur null wird akzeptiert.
  if (raw.encryption !== undefined && raw.encryption !== null) fail('Verschlüsselte Gruppe – von dieser App-Version nicht unterstützt');

  return {
    schema,
    name: str(raw.name, 'name', 60),
    currency,
    people,
    categories,
    rates,
    encryption: null,
  };
}

export function validateEntry(raw) {
  if (!isObj(raw)) fail('Buchung ist kein Objekt');
  const type = raw.type;
  if (type !== 'expense' && type !== 'settlement') fail('type ungültig');
  if (typeof raw.date !== 'string' || !DATE_RE.test(raw.date)) fail('date ungültig');

  if (!isObj(raw.split)) fail('split ungültig');
  const keys = Object.keys(raw.split);
  if (keys.length < 1 || keys.length > MAX_PEOPLE) fail('split ungültig');
  const split = {};
  let sum = 0;
  for (const k of keys) {
    id(k, 'split-Person');
    split[k] = int(raw.split[k], `split.${k}`, 0, 1000);
    sum += split[k];
  }
  if (sum <= 0) fail('split ohne Anteile');

  let original;
  if (raw.original !== undefined && raw.original !== null) {
    const o = raw.original;
    if (!isObj(o) || typeof o.currency !== 'string' || !CUR_RE.test(o.currency)) fail('original ungültig');
    original = {
      currency: o.currency,
      amount: int(o.amount, 'original.amount', 1, 1e13),
      rate: rate(o.rate, 'original.rate'),
    };
  }

  const entry = {
    schema: raw.schema === undefined ? 1 : int(raw.schema, 'schema', 1, 2),
    type,
    date: raw.date,
    amount: int(raw.amount, 'amount', 1, 1e11),
    category: type === 'expense' && raw.category != null ? id(raw.category, 'category') : null,
    note: str(raw.note, 'note', 300),
    paid_by: id(raw.paid_by, 'paid_by'),
    split,
  };
  if (original) entry.original = original;
  const ca = iso(raw.created_at, 'created_at');
  if (ca) entry.created_at = ca;
  if (raw.created_by !== undefined) entry.created_by = id(raw.created_by, 'created_by');
  const ua = iso(raw.updated_at, 'updated_at');
  if (ua) entry.updated_at = ua;
  if (raw.updated_by !== undefined) entry.updated_by = id(raw.updated_by, 'updated_by');
  return entry;
}

export function safeValidateEntry(raw) {
  try { return validateEntry(raw); } catch { return null; }
}

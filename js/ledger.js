// Reine Rechenfunktionen ohne Browser-Abhängigkeiten (in Node testbar).
//
// Konventionen
// - `amount` ist immer in der Basiswährung der Gruppe, in kleinster Einheit (Cent), ganzzahlig.
// - Fremdwährung: zusätzlich `original` = {currency, amount (kleinste Einheit), rate}.
//   `rate` = Einheiten Fremdwährung je 1 Einheit Basiswährung (z. B. 162.5 JPY je EUR).
// - Aufteilung `split` ist ein Objekt {personId: Gewicht}, ganzzahlig ≥ 0. Anteile sind
//   Gewicht / Summe der Gewichte. 50/50 = {a: 50, b: 50} oder {a: 1, b: 1}; beides gleichwertig.
// - Buchungstypen:
//     "expense"    – Ausgabe, `paid_by` hat bezahlt, Kosten werden nach `split` getragen
//     "settlement" – Ausgleich, `paid_by` zahlt an die einzige Person in `split` (100 %)
//   Beide werden für den Saldo gleich behandelt: Zahler +Betrag, Träger −Anteil.

export function currencyDigits(currency) {
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

export function parseMoney(input, digits = 2) {
  // "12,5" / "12.50" / "1.234,56" / "1234" -> kleinste Einheit; ungültig -> NaN
  if (typeof input !== 'string') return NaN;
  let s = input.trim().replace(/[\s€$£¥]/g, '');
  if (!s) return NaN;
  if (s.includes(',')) {
    if (digits === 0 && /^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, ''); // 1,234 ¥
    else s = s.replace(/\./g, '').replace(',', '.'); // deutsches Format
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s) && (digits === 0 || !/^\d+\.\d{1,2}$/.test(s))) {
    s = s.replace(/\./g, ''); // "1.234" als Tausenderpunkt
  }
  const re = digits > 0 ? new RegExp(`^\\d+(\\.\\d{0,${digits}})?$`) : /^\d+$/;
  if (!re.test(s)) return NaN;
  const [whole, frac = ''] = s.split('.');
  const minor = parseInt(whole, 10) * 10 ** digits + (digits ? parseInt((frac + '0'.repeat(digits)).slice(0, digits), 10) : 0);
  return Number.isSafeInteger(minor) ? minor : NaN;
}

export function parseAmount(input) {
  return parseMoney(input, 2);
}

export function formatMoney(minor, currency = 'EUR') {
  const d = currencyDigits(currency);
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(minor / 10 ** d);
  } catch {
    return `${(minor / 10 ** d).toFixed(d)} ${currency}`;
  }
}

export function toBase(minorForeign, foreignCurrency, rateValue, baseCurrency = 'EUR') {
  // Fremdbetrag -> Basiswährung (kleinste Einheit), kaufmännisch gerundet
  const major = minorForeign / 10 ** currencyDigits(foreignCurrency);
  return Math.round((major / rateValue) * 10 ** currencyDigits(baseCurrency));
}

export function settleUp(bal) {
  // Wenige Überweisungen, die alle Salden auf 0 bringen (Greedy: größter Schuldner an
  // größten Gläubiger). Ergebnis höchstens n−1 Zahlungen.
  const cred = Object.entries(bal).filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const debt = Object.entries(bal).filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const out = [];
  const byV = (a, b) => b.v - a.v || a.id.localeCompare(b.id);
  while (cred.length && debt.length) {
    cred.sort(byV); debt.sort(byV);
    const c = cred[0]; const d = debt[0];
    const x = Math.min(c.v, d.v);
    out.push({ from: d.id, to: c.id, amount: x });
    c.v -= x; d.v -= x;
    if (!c.v) cred.shift();
    if (!d.v) debt.shift();
  }
  return out;
}

export function formatAmount(cents, { sign = false } = {}) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const euro = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const str = `${euro},${String(abs % 100).padStart(2, '0')} €`;
  if (neg) return `−${str}`;
  return sign && cents > 0 ? `+${str}` : str;
}

export function isActive(entry) {
  return entry && !entry.deleted;
}

export function shares(entry, peopleIds) {
  // Verteilt `amount` exakt auf Personen; Rundungsreste nach größtem Nachkommaanteil,
  // bei Gleichstand in der Reihenfolge von `peopleIds`. Summe ist immer == amount.
  const ids = peopleIds.filter((id) => (entry.split?.[id] ?? 0) > 0);
  const result = Object.fromEntries(peopleIds.map((id) => [id, 0]));
  if (!ids.length) return result;
  const total = ids.reduce((s, id) => s + entry.split[id], 0);
  const parts = ids.map((id) => {
    const exact = (entry.amount * entry.split[id]) / total;
    return { id, floor: Math.floor(exact), frac: exact - Math.floor(exact) };
  });
  let rest = entry.amount - parts.reduce((s, p) => s + p.floor, 0);
  const order = [...parts].sort((a, b) => b.frac - a.frac || ids.indexOf(a.id) - ids.indexOf(b.id));
  for (const p of order) {
    if (rest <= 0) break;
    p.floor += 1;
    rest -= 1;
  }
  for (const p of parts) result[p.id] = p.floor;
  return result;
}

export function balances(entries, peopleIds) {
  // Positiv = Person bekommt Geld, negativ = Person schuldet.
  const bal = Object.fromEntries(peopleIds.map((id) => [id, 0]));
  for (const e of entries) {
    if (!isActive(e)) continue;
    if (e.paid_by in bal) bal[e.paid_by] += e.amount;
    const sh = shares(e, peopleIds);
    for (const id of peopleIds) bal[id] -= sh[id];
  }
  return bal;
}

export function settlementSuggestion(bal) {
  // Für zwei Personen: wer zahlt wem wie viel, damit der Saldo 0 ist.
  const ids = Object.keys(bal);
  if (ids.length !== 2) return null;
  const [a, b] = ids;
  if (bal[a] === 0) return null;
  return bal[a] < 0 ? { from: a, to: b, amount: -bal[a] } : { from: b, to: a, amount: bal[a] };
}

export function monthKey(date) {
  return date.slice(0, 7); // "2026-11-22" -> "2026-11"
}

export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function costFor(e, personId, peopleIds) {
  return personId ? shares(e, peopleIds)[personId] : e.amount;
}

export function expensesOnly(entries) {
  return entries.filter((e) => isActive(e) && e.type === 'expense');
}

export function categoryTotals(entries, month, { personId = null, peopleIds = [] } = {}) {
  const totals = new Map();
  for (const e of expensesOnly(entries)) {
    if (monthKey(e.date) !== month) continue;
    const v = costFor(e, personId, peopleIds);
    if (!v) continue;
    totals.set(e.category, (totals.get(e.category) ?? 0) + v);
  }
  return [...totals].map(([category, cents]) => ({ category, cents })).sort((a, b) => b.cents - a.cents);
}

export function monthlyTotals(entries, lastMonth, count, { personId = null, peopleIds = [] } = {}) {
  // Liefert `count` Monate bis einschließlich `lastMonth`, auch leere Monate (0).
  const keys = Array.from({ length: count }, (_, i) => shiftMonth(lastMonth, i - count + 1));
  const sums = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const e of expensesOnly(entries)) {
    const k = monthKey(e.date);
    if (k in sums) sums[k] += costFor(e, personId, peopleIds);
  }
  return keys.map((month) => ({ month, cents: sums[month] }));
}

export function toCsv(entries, people, categories, baseCurrency = 'EUR') {
  const pname = Object.fromEntries(people.map((p) => [p.id, p.name]));
  const cname = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  const ids = people.map((p) => p.id);
  const head = ['Datum', 'Typ', 'Kategorie', 'Notiz', `Betrag ${baseCurrency}`, 'Originalbetrag', 'Währung', 'Kurs', 'Bezahlt von',
    ...people.map((p) => `Anteil ${p.name}`)];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const bd = currencyDigits(baseCurrency);
  const eur = (c) => (c / 10 ** bd).toFixed(bd).replace('.', ',');
  const orig = (o) => (o ? [(o.amount / 10 ** currencyDigits(o.currency)).toFixed(currencyDigits(o.currency)).replace('.', ','), o.currency, String(o.rate).replace('.', ',')] : ['', '', '']);
  const rows = entries.filter(isActive).sort((a, b) => a.date.localeCompare(b.date)).map((e) => {
    const sh = shares(e, ids);
    return [e.date, e.type === 'settlement' ? 'Ausgleich' : 'Ausgabe', cname[e.category] ?? e.category ?? '',
      e.note, eur(e.amount), ...orig(e.original), pname[e.paid_by] ?? e.paid_by, ...ids.map((id) => eur(sh[id]))].map(q).join(';');
  });
  return [head.map(q).join(';'), ...rows].join('\r\n') + '\r\n';
}

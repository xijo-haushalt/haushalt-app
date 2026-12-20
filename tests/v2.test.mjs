// Gruppen, Währungen, Validierung (Version 2)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/ledger.js';
import { validateConfig, validateEntry, ValidationError } from '../js/validate.js';

test('Gewichte und Teilnehmerauswahl', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const e = { type: 'expense', amount: 1000, paid_by: 'a', split: { a: 1, b: 1, c: 1, d: 0 } };
  const s = L.shares(e, ids);
  assert.equal(s.a + s.b + s.c + s.d, 1000);
  assert.equal(s.d, 0);
  assert.deepEqual(L.shares({ ...e, split: { a: 2, b: 1, c: 1 } }, ids), { a: 500, b: 250, c: 250, d: 0 });
});

test('Ausgleich mit 12 Personen: wenige Zahlungen, alles auf 0', () => {
  const ids = Array.from({ length: 12 }, (_, i) => `p${i + 1}`);
  const entries = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 80; i++) {
    const split = Object.fromEntries(ids.map((id) => [id, rnd() < 0.7 ? 1 : 0]));
    split.p1 = 1;
    entries.push({ type: 'expense', amount: 100 + Math.floor(rnd() * 20000), paid_by: ids[Math.floor(rnd() * 12)], split });
  }
  const bal = L.balances(entries, ids);
  assert.equal(Object.values(bal).reduce((a, b) => a + b, 0), 0);
  const plan = L.settleUp(bal);
  assert.ok(plan.length <= 11, `zu viele Zahlungen: ${plan.length}`);
  for (const t of plan) entries.push({ type: 'settlement', amount: t.amount, paid_by: t.from, split: { [t.to]: 1 } });
  assert.ok(Object.values(L.balances(entries, ids)).every((v) => v === 0));
});

test('Währungen', () => {
  assert.equal(L.currencyDigits('JPY'), 0);
  assert.equal(L.currencyDigits('EUR'), 2);
  assert.equal(L.parseMoney('1.234', 0), 1234);
  assert.ok(Number.isNaN(L.parseMoney('12,5', 0)));
  assert.equal(L.parseMoney('12.50', 2), 1250);
  assert.equal(L.toBase(12340, 'JPY', 162.5), 7594);
  assert.equal(L.toBase(1000, 'CHF', 0.94), 1064);
  assert.match(L.formatMoney(12340, 'JPY'), /12\.340/);
});

const goodCfg = {
  schema: 2, name: 'Reise', currency: 'EUR',
  people: [{ id: 'p1', name: 'Alex' }, { id: 'p2', name: 'Sam' }],
  categories: [{ id: 'essen', icon: '🍜', name: 'Essen', archived: false }],
  rates: { JPY: 162.5 }, encryption: null,
};
const goodEntry = {
  schema: 2, type: 'expense', date: '2027-04-02', amount: 7594, category: 'essen', note: 'Abendessen',
  paid_by: 'p1', split: { p1: 1, p2: 1 }, original: { currency: 'JPY', amount: 12340, rate: 162.5 },
  created_at: '2027-04-02T10:00:00.000Z', created_by: 'p1',
};

test('Validierung lässt gültige Daten durch (auch v1)', () => {
  assert.equal(validateConfig(goodCfg).people.length, 2);
  assert.deepEqual(validateEntry(goodEntry).original, goodEntry.original);
  const v1 = { type: 'settlement', date: '2026-11-11', amount: 500, paid_by: 'p2', split: { p1: 100, p2: 0 }, category: null, note: 'Ausgleich' };
  assert.equal(validateEntry(v1).schema, 1);
  const v1cfg = { schema: 1, currency: 'EUR', people: goodCfg.people, categories: goodCfg.categories, encryption: null };
  assert.equal(validateConfig(v1cfg).name, '');
});

test('Validierung verwirft präparierte Daten', () => {
  const bad = [
    { ...goodEntry, split: { p1: '50"><img src=x onerror=alert(1)>', p2: 50 } },
    { ...goodEntry, split: { '"><script>': 1 } },
    { ...goodEntry, paid_by: '<b>x</b>' },
    { ...goodEntry, amount: '1000' },
    { ...goodEntry, amount: 1.5 },
    { ...goodEntry, amount: -5 },
    { ...goodEntry, date: '2027-04-02"><x' },
    { ...goodEntry, category: 'a b' },
    { ...goodEntry, note: 'x'.repeat(301) },
    { ...goodEntry, original: { currency: 'jpy', amount: 1, rate: 1 } },
    { ...goodEntry, original: { currency: 'JPY', amount: 1, rate: 0 } },
    { ...goodEntry, split: { p1: 0 } },
    { ...goodEntry, type: 'gift' },
    { ...goodEntry, split: { __proto__: null } },
  ];
  for (const b of bad) assert.throws(() => validateEntry(b), ValidationError, JSON.stringify(b).slice(0, 80));
  assert.throws(() => validateConfig({ ...goodCfg, people: [{ id: 'p1"><x', name: 'a' }] }), ValidationError);
  assert.throws(() => validateConfig({ ...goodCfg, people: [{ id: 'p1', name: 'a' }, { id: 'p1', name: 'b' }] }), ValidationError);
  assert.throws(() => validateConfig({ ...goodCfg, currency: 'EUR<' }), ValidationError);
  assert.throws(() => validateConfig({ ...goodCfg, encryption: { alg: 'x' } }), ValidationError);
});

test('Validierung entfernt unbekannte Felder', () => {
  const e = validateEntry({ ...goodEntry, html: '<script>', __evil: 1 });
  assert.equal(e.html, undefined);
  assert.equal(e.__evil, undefined);
});

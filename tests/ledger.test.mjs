// Ausführen: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/ledger.js';
import { encodeFile, decodeFile, EncryptedFileError } from '../js/codec.js';

const P = ['p1', 'p2'];
const exp = (amount, paid_by, split = { p1: 50, p2: 50 }, extra = {}) =>
  ({ type: 'expense', date: '2026-11-10', amount, paid_by, split, category: 'lebensmittel', ...extra });

test('parseAmount', () => {
  assert.equal(L.parseAmount('12,5'), 1250);
  assert.equal(L.parseAmount('12.50'), 1250);
  assert.equal(L.parseAmount('1.234,56'), 123456);
  assert.equal(L.parseAmount('1.234'), 123400);
  assert.equal(L.parseAmount('7'), 700);
  assert.equal(L.parseAmount(' 3,99 € '), 399);
  assert.ok(Number.isNaN(L.parseAmount('abc')));
});

test('parseAmount lehnt drei Nachkommastellen ab', () => {
  assert.ok(Number.isNaN(L.parseAmount('1,234')));
});

test('formatAmount', () => {
  assert.equal(L.formatAmount(123456), '1.234,56 €');
  assert.equal(L.formatAmount(-5), '−0,05 €');
  assert.equal(L.formatAmount(100, { sign: true }), '+1,00 €');
});

test('shares summiert exakt und rundet deterministisch', () => {
  assert.deepEqual(L.shares(exp(1001, 'p1'), P), { p1: 501, p2: 500 });
  assert.deepEqual(L.shares(exp(1000, 'p1', { p1: 70, p2: 30 }), P), { p1: 700, p2: 300 });
  assert.deepEqual(L.shares(exp(999, 'p1', { p2: 100 }), P), { p1: 0, p2: 999 });
  for (let a = 1; a < 500; a += 7) {
    const s = L.shares(exp(a, 'p1', { p1: 33, p2: 67 }), P);
    assert.equal(s.p1 + s.p2, a);
  }
});

test('balances und Ausgleich', () => {
  const entries = [
    exp(5000, 'p1'),                       // p2 schuldet 25
    exp(2000, 'p2', { p1: 100 }),          // p1 schuldet 20 (p2 hat für p1 ausgelegt)
    exp(1000, 'p2', {}, { deleted: true }), // gelöscht, zählt nicht
  ];
  const bal = L.balances(entries, P);
  assert.deepEqual(bal, { p1: 500, p2: -500 });
  const s = L.settlementSuggestion(bal);
  assert.deepEqual(s, { from: 'p2', to: 'p1', amount: 500 });
  entries.push({ type: 'settlement', date: '2026-11-11', amount: 500, paid_by: 'p2', split: { p1: 100 } });
  assert.deepEqual(L.balances(entries, P), { p1: 0, p2: 0 });
  assert.equal(L.settlementSuggestion({ p1: 0, p2: 0 }), null);
});

test('Auswertung ignoriert Ausgleiche und rechnet Anteile', () => {
  const entries = [
    exp(4000, 'p1', { p1: 50, p2: 50 }, { category: 'restaurant' }),
    exp(1000, 'p1', { p1: 100 }, { category: 'kleidung' }),
    exp(3000, 'p2', { p1: 50, p2: 50 }, { date: '2026-10-03' }),
    { type: 'settlement', date: '2026-11-12', amount: 999, paid_by: 'p2', split: { p1: 100 } },
  ];
  assert.deepEqual(L.categoryTotals(entries, '2026-11'),
    [{ category: 'restaurant', cents: 4000 }, { category: 'kleidung', cents: 1000 }]);
  assert.deepEqual(L.categoryTotals(entries, '2026-11', { personId: 'p2', peopleIds: P }),
    [{ category: 'restaurant', cents: 2000 }]);
  assert.deepEqual(L.monthlyTotals(entries, '2026-11', 3),
    [{ month: '2026-09', cents: 0 }, { month: '2026-10', cents: 3000 }, { month: '2026-11', cents: 5000 }]);
});

test('shiftMonth über Jahresgrenze', () => {
  assert.equal(L.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(L.shiftMonth('2026-12', 1), '2027-01');
});

test('CSV-Export', () => {
  const csv = L.toCsv([exp(1001, 'p1', undefined, { note: 'Markt "Bio"' })],
    [{ id: 'p1', name: 'Simon' }, { id: 'p2', name: 'Anna' }], [{ id: 'lebensmittel', name: 'Lebensmittel' }]);
  assert.match(csv, /"2026-11-10";"Ausgabe";"Lebensmittel";"Markt ""Bio""";"10,01";"";"";"";"Simon";"5,01";"5,00"/);
});

test('Codec: Klartext-Rundreise und Erkennung verschlüsselter Dateien', async () => {
  const obj = { a: 1, note: 'Käse' };
  assert.deepEqual(await decodeFile(await encodeFile(obj)), obj);
  const env = JSON.stringify({ enc: 'aes-256-gcm', v: 1, iv: 'x', ct: 'y' });
  await assert.rejects(decodeFile(env), EncryptedFileError);
  // Mit einem (Test-)Cipher funktioniert die Rundreise bereits:
  const fake = {
    encrypt: async (b) => ({ iv: 'iv', ct: Buffer.from(b).toString('base64') }),
    decrypt: async ({ ct }) => new Uint8Array(Buffer.from(ct, 'base64')),
  };
  assert.deepEqual(await decodeFile(await encodeFile(obj, fake), fake), obj);
});

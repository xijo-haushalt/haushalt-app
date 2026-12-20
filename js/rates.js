// Wechselkurse der EZB über die freie Frankfurter-API (kein Schlüssel nötig).
// Wird nur auf Knopfdruck abgefragt; Kurse lassen sich immer auch von Hand eintragen
// (z. B. den Kurs aus der Kartenabrechnung).

import { CUR_RE } from './validate.js';

export async function fetchRate(base, currency) {
  if (!CUR_RE.test(base) || !CUR_RE.test(currency)) throw new Error('Währungscode ungültig');
  const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${base}&symbols=${currency}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Kurs für ${currency} nicht verfügbar`);
  const data = await res.json();
  const r = data?.rates?.[currency];
  if (typeof r !== 'number' || !(r > 0)) throw new Error(`Kurs für ${currency} nicht verfügbar`);
  return { rate: r, date: typeof data.date === 'string' ? data.date.slice(0, 10) : '' };
}

export const COMMON_CURRENCIES = ['EUR', 'CHF', 'GBP', 'USD', 'JPY', 'CZK', 'PLN', 'HUF', 'DKK', 'SEK', 'NOK',
  'TRY', 'CAD', 'AUD', 'NZD', 'THB', 'KRW', 'CNY', 'SGD', 'MXN', 'BRL', 'ZAR', 'INR', 'IDR', 'ISK', 'RON'];

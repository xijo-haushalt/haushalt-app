// Codec-Schicht: Jede Datei im Daten-Repo läuft beim Schreiben durch encodeFile()
// und beim Lesen durch decodeFile(). Heute wird Klartext-JSON geschrieben.
//
// Vorbereitung für Verschlüsselung (noch NICHT aktiv)
// -------------------------------------------------
// config.json bleibt immer Klartext und enthält das Feld `encryption`:
//   null                       -> Klartext (aktueller Stand)
//   {                           -> geplantes Format, wenn aktiviert:
//     "alg": "aes-256-gcm",
//     "kdf": "pbkdf2-sha256", "iterations": 600000, "salt": "<base64>",
//     "check": <Umschlag mit bekanntem Klartext, um die Passphrase zu prüfen>
//   }
//
// Eine verschlüsselte Buchungsdatei ist ein JSON-"Umschlag":
//   { "enc": "aes-256-gcm", "v": 1, "iv": "<base64, 12 Byte>", "ct": "<base64>" }
// `ct` ist das verschlüsselte UTF-8-JSON der Buchung. Klartext- und verschlüsselte
// Dateien können nebeneinander existieren; decodeFile() erkennt den Umschlag am Feld `enc`.
//
// Aktivieren heißt später: einen `cipher` mit encrypt(bytes)/decrypt({iv, ct}) über die
// Web Crypto API bauen (Schlüssel aus Passphrase + salt), ihn an encodeFile/decodeFile
// übergeben und alle bestehenden Dateien einmal neu schreiben.

export const ENVELOPE_ALG = 'aes-256-gcm';

export class EncryptedFileError extends Error {
  constructor() {
    super('Datei ist verschlüsselt, Verschlüsselung ist in dieser App-Version noch nicht aktiviert.');
    this.name = 'EncryptedFileError';
  }
}

export function isEnvelope(obj) {
  return !!obj && typeof obj === 'object' && typeof obj.enc === 'string' && 'ct' in obj;
}

export async function encodeFile(obj, cipher = null) {
  if (cipher) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    const { iv, ct } = await cipher.encrypt(bytes);
    return JSON.stringify({ enc: ENVELOPE_ALG, v: 1, iv, ct }, null, 2) + '\n';
  }
  return JSON.stringify(obj, null, 2) + '\n';
}

export async function decodeFile(text, cipher = null) {
  const obj = JSON.parse(text);
  if (!isEnvelope(obj)) return obj;
  if (!cipher) throw new EncryptedFileError();
  const bytes = await cipher.decrypt({ iv: obj.iv, ct: obj.ct });
  return JSON.parse(new TextDecoder().decode(bytes));
}

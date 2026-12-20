# Haushaltsbuch

Gemeinsame Ausgaben erfassen, aufteilen und auswerten: im Haushalt zu zweit oder in Gruppen
bis etwa 12 Personen (Reisen, Veranstaltungen), am Handy, auch offline und in Fremdwährung.
Die App ist eine Web-App (PWA) auf GitHub Pages. Jede Abrechnungsgruppe hat ihr eigenes privates
GitHub-Repo, eine JSON-Datei pro Buchung. Kosten: keine.

**Funktionen**
- **Mehrere Abrechnungsgruppen** auf einem Gerät, z. B. „Haushalt“ und „Reise 2027“. Wechsel über den Titel oben.
- **Erfassen in Sekunden:** Betrag, Kategorie, Notiz, Datum, wer bezahlt hat, für wen
  - zu zweit: 50/50, nur eine Person, andere Quote
  - in Gruppen: Personen an- und abwählen, optional Gewichte (z. B. Paar = 2×)
- **Fremdwährung:** Betrag in Originalwährung plus Kurs. Die Abrechnung läuft in der Gruppenwährung.
  Der erste Kurs je Währung wird als Vorschlag für die Gruppe gespeichert, EZB-Kurse lassen sich auf Knopfdruck holen.
- **Saldo und Ausgleich:** „Du bekommst / du schuldest“, Salden aller Personen und ein Vorschlag mit
  möglichst wenigen Überweisungen. „Bezahlt“ bucht eine Überweisung, Teilbeträge sind möglich.
- **Auswertung** nach Monat und Kategorie, Verlauf über 12 Monate, Gruppe gesamt oder eigener Anteil
- **Einladungslink** für Mitreisende: antippen, beitreten, Namen wählen, fertig, ohne GitHub-Account
- **Offline:** Einträge warten auf dem Handy und werden beim nächsten Netz hochgeladen
- **Export:** CSV (Excel) und Backup aller Rohdaten (JSON)

---

## Einrichtung Teil 1: Haushalt (einmalig, ca. 20 Minuten)

Man braucht nur einen Browser, installieren muss man nichts.

### 1. GitHub-Organisation anlegen

Ein fine-grained Token kann immer nur auf Repos **eines** Accounts oder **einer** Organisation
zugreifen. Damit beide Personen im Haushalt eigene Tokens nutzen können, liegen die Repos in einer
gemeinsamen Organisation.

1. Beide brauchen einen GitHub-Account (kostenlos).
2. Eine Person legt die Organisation an: Profilbild → *Your organizations* → *New organization* → **Free**,
   Name z. B. `meine-organisation`.
3. **Wichtig:** Organisation → *Settings* → *Member privileges* → *Base permissions* auf **No permission**.
   Sonst kann jedes Mitglied über die GitHub-Webseite alle privaten Repos der Organisation lesen.
4. Organisation → *People* → *Invite member*: Partner/in einladen. Danach unter *Repositories* →
   `haushalt-daten` → *Settings* → *Collaborators and teams* Schreibzugriff geben.

### 2. Repos anlegen

| Repo | Sichtbarkeit | Inhalt |
|---|---|---|
| `haushalt-app` | **Public** | Inhalt dieses Ordners (die App, keine Daten) |
| `haushalt-daten` | **Private** | leer lassen, die App richtet es ein |

**App-Repo:**
1. *New repository* → `haushalt-app`, *Public*, „Add a README“ anhaken.
2. *Add file* → *Upload files* → alle Dateien und Ordner dieses Ordners hineinziehen → *Commit changes*.
3. *Settings* → *Pages* → Source *Deploy from a branch*, Branch `main`, Ordner `/ (root)` → *Save*.
4. Nach ein bis zwei Minuten läuft die App unter `https://meine-organisation.github.io/haushalt-app/`.

Das App-Repo muss öffentlich sein, weil GitHub Pages bei privaten Repos im Free-Plan nicht
verfügbar ist. Es enthält nur Programmcode.

### 3. Token erstellen (jede Person ihren eigenen)

1. Profilbild → *Settings* → *Developer settings* → *Personal access tokens* → **Fine-grained tokens** → *Generate new token*.
2. **Resource owner:** die Organisation, *nicht* der eigene Account.
3. **Expiration:** z. B. 1 Jahr. Ablauf als Termin in den Kalender eintragen.
4. **Repository access:** *Only select repositories* → `haushalt-daten`.
5. **Permissions → Contents:** *Read and write*.
6. *Generate token*, den Token (`github_pat_…`) kopieren. Er wird nur einmal angezeigt.

Wenn der Token als *pending* erscheint, verlangt die Organisation eine Freigabe. Dann unter
Organisation → *Settings → Personal access tokens → Pending requests* genehmigen.

### 4. App auf dem Handy einrichten

1. App-URL in Chrome öffnen → *Gruppe mit eigenem Token verbinden*.
2. Name „Haushalt“, Organisation, `haushalt-daten`, Token → *Verbinden*.
3. Die erste Person sieht „Neues Daten-Repo einrichten“: Gruppenname, Art *Haushalt*,
   Währung, eigener Name und Name der zweiten Person eintragen → *Einrichten*.
4. Die zweite Person verbindet sich mit ihrem eigenen Token und wählt unter *Setup* ihren Namen.
5. Chrome-Menü (⋮) → **App installieren**.

---

## Einrichtung Teil 2: Reise oder Veranstaltung (je Gruppe ca. 5 Minuten)

Die Mitreisenden brauchen **keinen** GitHub-Account. Sie bekommen einen Einladungslink mit einem
Gruppen-Token, der nur dieses eine Repo öffnet.

1. In der Organisation ein neues **privates** Repo anlegen, z. B. `reise-2027`.
2. Einen **neuen** fine-grained Token erstellen wie oben, aber:
   - Name z. B. „Gruppe Reise 2027“
   - *Only select repositories* → **nur** `reise-2027`
   - **Expiration:** kurz nach dem geplanten Abrechnungsende (z. B. Reise + 1 Monat)
3. In der App: Titel oben antippen → *Gruppe mit eigenem Token verbinden* → Repo `reise-2027`,
   den Gruppen-Token → *Verbinden* → einrichten mit Art *Reise / Veranstaltung*.
   Die Namen der anderen kann man gleich eintragen (mit Komma), sie können sich aber auch selbst hinzufügen.
4. *Setup* → **Einladungslink teilen** → per Messenger an die Gruppe schicken.
5. Mitreisende öffnen den Link → *Gruppe beitreten* → eigenen Namen wählen oder „Mich hinzufügen“ →
   App installieren. Fertig.

Nach der Abrechnung: Token auf GitHub löschen (oder einfach ablaufen lassen). Die Daten bleiben im Repo.

---

## Bedienung

- **Gruppe wechseln:** Titel oben antippen.
- **Erfassen:** Betrag tippen, ggf. Währung wählen, Kategorie antippen, *Speichern*. „Bezahlt von“ ist
  auf dich voreingestellt, „Für wen“ auf alle bzw. 50/50.
- **Gewichte:** Gilt eine Person doppelt (z. B. ein Paar mit einem Handy), *Gewichte* antippen und mit + erhöhen.
- **Fremdwährung:** Kurs = wie viele Einheiten Fremdwährung 1 Einheit Gruppenwährung kosten
  (1 EUR = 162,5 JPY). *Kurs holen* lädt den aktuellen EZB-Referenzkurs. Für die genaueste
  Abrechnung trägst du den Kurs deiner Kartenabrechnung von Hand ein. Bestehende Buchungen behalten ihren Kurs.
- **Liste:** Buchung antippen zum Bearbeiten oder Löschen. ⏳ heißt: noch nicht hochgeladen.
- **Saldo:** Vorschlag zum Ausgleich. Nach einer Überweisung *Bezahlt* antippen. Einen Ausgleich löscht
  man in der Liste durch Antippen.
- **Setup:** eigener Name, Personen, Wechselkurse, Kategorien, Einladen, Export, Backup, Gruppe entfernen.

---

## Sicherheit

**Was ein Gruppen-Token erlaubt:** Wer ihn hat, also wer den Einladungslink besitzt oder ein Gerät der
Gruppe kontrolliert, kann die Daten **dieser einen Gruppe** lesen, ändern und löschen. Mit Git-Kenntnissen
kann er auch die Historie überschreiben, denn Schutzregeln für Branches gibt es bei privaten Repos im
Free-Plan nicht. Er kommt **nicht** an andere Repos (Haushalt, App-Code), nicht an Accounts und nicht an die
Organisation.

**Schutz gegen präparierte Daten:** Weil jedes Gruppenmitglied beliebige Dateien schreiben kann, behandelt
die App alle Daten aus dem Repo als nicht vertrauenswürdig:
1. **Strenge Prüfung** (`js/validate.js`): Jede Datei muss exakt dem Schema entsprechen (Typen, Wertebereiche,
   IDs nur `a–z0–9-`). Ungültige Buchungen werden übersprungen und unter *Setup* gezählt. Eine ungültige
   `config.json` wird komplett abgelehnt, die letzte gültige Fassung bleibt aktiv.
2. **Escaping:** Jeder Text erscheint als Text, nie als HTML.
3. **Content Security Policy** (`index.html`): Der Browser führt nur die eigenen Skriptdateien der App aus.
   Eingeschleuster Code läuft auch dann nicht, wenn eine der beiden Maßnahmen oben eine Lücke hätte.
   Netzwerkzugriffe sind nur zu `api.github.com` und `api.frankfurter.dev` erlaubt.

Das ist wichtig, weil auf einem Gerät mehrere Tokens liegen können: Ohne diese Maßnahmen könnte ein
präparierter Reise-Eintrag den Haushalts-Token auslesen.

**Einladungslink:** Der Token steht hinter `#` und wird deshalb an keinen Server übertragen, auch nicht an
GitHub Pages. Die App löscht ihn beim Öffnen sofort aus Adresszeile und Verlauf. Im Messenger-Verlauf
bleibt er aber stehen. Behandle den Link wie einen Schlüssel: nur an die Gruppe schicken, Token mit
Ablaufdatum, bei Verdacht den Token auf GitHub löschen und einen neuen Link verschicken.

**Backup:** Jedes Gerät hat eine vollständige Kopie. *Setup → Backup herunterladen* speichert alle Rohdaten
ohne Token als JSON. Damit lässt sich ein gelöschtes oder manipuliertes Repo wiederherstellen (siehe unten).

**Handy verloren:** den Token auf github.com widerrufen. *Gruppe von diesem Gerät entfernen* löscht Token
und lokale Daten einer Gruppe vom Gerät.

---

## Technik

### Daten-Repo

```
config.json                                  Name, Währung, Personen, Kategorien, Kurse
entries/2027/04/20270402T100000Z-p1-a7k2c9.json
```

`config.json` (Schema 2):

```json
{
  "schema": 2, "name": "Reise 2027", "currency": "EUR",
  "people": [{ "id": "p1", "name": "Alex" }, { "id": "p2", "name": "Sam" }],
  "categories": [{ "id": "essen", "icon": "🍜", "name": "Essen & Trinken", "archived": false }],
  "rates": { "JPY": 162.5 },
  "encryption": null
}
```

Eine Buchung:

```json
{
  "schema": 2, "type": "expense", "date": "2027-04-02",
  "amount": 7594,
  "original": { "currency": "JPY", "amount": 12340, "rate": 162.5 },
  "category": "essen", "note": "Abendessen", "paid_by": "p1",
  "split": { "p1": 1, "p2": 2, "p3": 0 },
  "created_at": "2027-04-02T10:00:00.000Z", "created_by": "p1"
}
```

- `amount`: Betrag in Gruppenwährung, kleinste Einheit (Cent), ganzzahlig. Allein maßgeblich für die Abrechnung.
- `original`: optional, Betrag in Originalwährung (kleinste Einheit, Yen haben keine) und verwendeter Kurs.
- `split`: Gewichte je Person, ganzzahlig. Anteil = Gewicht / Summe. Version-1-Daten (`{p1: 50, p2: 50}`) sind
  damit automatisch gültig.
- `type: "settlement"`: Ausgleich, `paid_by` zahlt an die Person mit Gewicht > 0.
- Saldo je Person = bezahlt − Anteile. Rundungscents werden deterministisch verteilt, die Anteile ergeben
  immer genau den Betrag. Der Ausgleichsvorschlag braucht höchstens n − 1 Überweisungen.
- Eine Datei pro Buchung heißt: Viele Personen können gleichzeitig erfassen, ohne Konflikte. Wird dieselbe
  Buchung gleichzeitig bearbeitet, gewinnt die letzte Änderung.
- Personen und Kategorien werden nie gelöscht, nur umbenannt bzw. ausgeblendet.

Auswertung in Python, direkt aus einem Klon des Daten-Repos:

```python
import json, pathlib, pandas as pd
rows = [json.loads(p.read_text(encoding="utf-8")) for p in pathlib.Path("entries").rglob("*.json")]
df = pd.DataFrame(rows).query("type == 'expense'")
df["eur"] = df["amount"] / 100
print(df.groupby([df["date"].str[:7], "category"])["eur"].sum().unstack(fill_value=0))
```

Repo aus einem Backup wiederherstellen (in einem leeren Klon des Daten-Repos, danach committen und pushen):

```python
import json, pathlib
backup = json.loads(pathlib.Path("reise-2027-backup-2027-04-20.json").read_text(encoding="utf-8"))
for path, obj in backup["files"].items():
    p = pathlib.Path(path); p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
```

### App-Dateien

| Datei | Aufgabe |
|---|---|
| `index.html`, `styles.css` | Gerüst, Content Security Policy, Gestaltung (hell/dunkel automatisch) |
| `js/app.js` | Oberfläche |
| `js/ledger.js` | Rechenlogik: Beträge, Währungen, Anteile, Saldo, Ausgleichsvorschlag, Auswertung, CSV |
| `js/validate.js` | Strenge Prüfung aller Daten aus dem Repo |
| `js/groups.js` | Gruppen auf dem Gerät, Einladungslinks, Umstieg von Version 1 |
| `js/sync.js` | Abgleich mit dem Repo, Warteschlange, Einrichtung, Backup |
| `js/github.js` | GitHub-REST-API |
| `js/rates.js` | EZB-Kurse über api.frankfurter.dev |
| `js/store.js` | lokaler Speicher (IndexedDB, eine Datenbank je Gruppe) |
| `js/codec.js` | Lesen/Schreiben der Dateien, Vorbereitung Verschlüsselung |
| `sw.js` | Service Worker: App offline verfügbar |
| `tests/` | Unit-Tests und Browser-Test |

Kein Build-Schritt, keine Abhängigkeiten.

**Update der App:** Dateien im App-Repo ersetzen und in `sw.js` die `VERSION` erhöhen. Die Handys laden die
neue Version im Hintergrund und nutzen sie ab dem übernächsten Öffnen. Beim Umstieg von Version 1 wird der
bisherige Haushalt automatisch zur Gruppe „Haushalt“, die Daten bleiben unverändert.

**Tests:**
- `npm test`: Rechenlogik, Währungen, Ausgleich mit 12 Personen, Prüfung inkl. 14 präparierter Angriffsdateien (Node ≥ 20)
- `python3 tests/e2e_v2_test.py . - /tmp/shots`: kompletter Ablauf im Browser gegen eine simulierte GitHub-API.
  Getestet werden Haushalt, Reisegruppe mit 13 Personen, Yen-Buchungen, Kursabruf, Gewichte,
  Beitritt per Link, Selbst-Hinzufügen, Ausgleich, Angriffe (HTML in Notizen, Payload im Split, kaputtes
  JSON, Prototype Pollution, ungültige Config, CSP), Gruppenwechsel, Backup ohne Token, Offline und ungültiger Link.
  Braucht Python mit Playwright und Chrome. Mit einem Ordner der Version 1 statt `-` wird zusätzlich
  der Umstieg getestet.

### Verschlüsselung (vorbereitet, nicht aktiv)

Alle Dateien laufen durch `js/codec.js`, dort sind das Umschlagformat und die geplanten Felder in
`config.json` beschrieben. Heute akzeptiert die App nur `"encryption": null`. Zum Aktivieren fehlen
Schlüsselableitung aus einer gemeinsamen Passphrase (Web Crypto API, PBKDF2 → AES-GCM), Passphrase-Eingabe
und eine einmalige Umschlüsselung. Bei Gruppen müsste die Passphrase im Einladungslink mitreisen. Gegenüber
GitHub schützt das, gegenüber einem kompromittierten Gruppengerät nicht.

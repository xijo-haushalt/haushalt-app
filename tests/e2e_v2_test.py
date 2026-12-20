"""End-to-End-Test Version 2: Umstieg von v1, Gruppen, 12 Personen, Fremdwährung,
Einladungslink, Angriffe mit präparierten Dateien.

Aufruf: python3 tests/e2e_v2_test.py <app-ordner> <app-v1-ordner oder -> <screenshot-ordner>
Mit "-" statt eines v1-Ordners wird der Umstiegstest übersprungen und der Haushalt direkt in v2 angelegt.
"""
import base64, datetime, hashlib, json, re, sys, threading, http.server, os
TODAY = datetime.date.today().isoformat()
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright, expect

APP_V2, SHOTS = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[3])
APP_V1 = None if sys.argv[2] == "-" else os.path.abspath(sys.argv[2])
os.makedirs(SHOTS, exist_ok=True)
PORT = 8766
ORIGIN = f"http://127.0.0.1:{PORT}"
T_HOME = "github_pat_home_owner_0001"
T_TRIP = "github_pat_trip_group_0002"
TOKENS = {T_HOME: {"haushalt-daten"}, T_TRIP: {"reise-2027"}}
SERVE = {"dir": APP_V1 or APP_V2}


class Repo:
    def __init__(self):
        self.files = {}
        self.commits = 0
    @staticmethod
    def sha(text):
        return hashlib.sha1(text.encode()).hexdigest()


repos = {"haushalt-daten": Repo(), "reise-2027": Repo()}
state = {"offline": False}
CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,PUT,DELETE,OPTIONS", "content-type": "application/json"}


def handle(route):
    req = route.request
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS)
    if state["offline"]:
        return route.abort("internetdisconnected")
    ok = lambda data, status=200: route.fulfill(status=status, headers=CORS, body=json.dumps(data))
    u = urlparse(req.url)
    if u.netloc == "api.frankfurter.dev":
        return ok({"base": "EUR", "date": "2026-11-27", "rates": {"JPY": 163.2}})
    m = re.match(r"^/repos/org/([^/]+)(.*)$", u.path)
    if not m or m.group(1) not in repos:
        return ok({"message": "Not Found"}, 404)
    name, sub = m.group(1), m.group(2)
    token = (req.headers.get("authorization") or "").removeprefix("Bearer ")
    if token not in TOKENS:
        return ok({"message": "Bad credentials"}, 401)
    if name not in TOKENS[token]:
        return ok({"message": "Not Found"}, 404)  # so verhält sich GitHub bei fehlendem Zugriff
    repo = repos[name]
    if sub == "" and req.method == "GET":
        return ok({"default_branch": "main"})
    if sub.startswith("/git/trees/"):
        if not repo.files:
            return ok({"message": "Git Repository is empty."}, 409)
        return ok({"truncated": False, "tree": [{"path": p, "type": "blob", "sha": repo.sha(t)} for p, t in repo.files.items()]})
    if sub.startswith("/git/blobs/"):
        sha = sub.rsplit("/", 1)[1]
        for t in repo.files.values():
            if repo.sha(t) == sha:
                return ok({"content": base64.b64encode(t.encode()).decode(), "encoding": "base64"})
        return ok({"message": "Not Found"}, 404)
    if sub.startswith("/contents/"):
        path = unquote(sub[len("/contents/"):])
        cur = repo.files.get(path)
        if req.method == "GET":
            if cur is None:
                return ok({"message": "Not Found"}, 404)
            return ok({"sha": repo.sha(cur), "content": base64.b64encode(cur.encode()).decode()})
        body = json.loads(req.post_data or "{}")
        if req.method == "PUT":
            if cur is not None and body.get("sha") != repo.sha(cur):
                return ok({"message": "sha does not match"}, 409 if body.get("sha") else 422)
            text = base64.b64decode(body["content"]).decode()
            repo.files[path] = text
            repo.commits += 1
            return ok({"content": {"sha": repo.sha(text)}}, 201 if cur is None else 200)
        if req.method == "DELETE":
            if cur is None or body.get("sha") != repo.sha(cur):
                return ok({"message": "conflict"}, 409)
            del repo.files[path]
            repo.commits += 1
            return ok({"commit": {}})
    return ok({"message": "unhandled"}, 400)


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        self.directory = SERVE["dir"]
        return super().translate_path(path)
    def log_message(self, *a):
        pass


def serve():
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def entries(name):
    return {p: json.loads(t) for p, t in repos[name].files.items() if p.startswith("entries/")}


errors = []


def new_device(browser, name, **kw):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                              service_workers="block", locale="de-DE", accept_downloads=True, **kw)
    ctx.set_default_timeout(8000)
    ctx.route("https://api.github.com/**", handle)
    ctx.route("https://api.frankfurter.dev/**", handle)
    page = ctx.new_page()
    page.on("console", lambda m: m.type == "error" and errors.append(f"{name}: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"{name}: {e}"))
    page.on("dialog", lambda d: d.accept())
    return ctx, page


def wait_synced(page):
    page.wait_for_timeout(900)
    expect(page.locator("#sync")).to_have_text("Synchron ✓", timeout=8000)


def add_expense(page, amount, cat, note, paid=None, currency=None, rate=None, toggle=(), weights=None):
    page.click('[data-tab="capture"]')
    if currency:
        page.select_option("#currency", currency)
    if rate:
        page.fill("#rate", rate)
    page.fill("#amount", amount)
    page.click(f'[data-action="cat"][data-id="{cat}"]')
    page.fill("#note", note)
    if paid:
        if page.locator("#paidBy").count():
            page.select_option("#paidBy", paid)
        else:
            page.click(f'[data-action="paid"][data-id="{paid}"]')
    for pid in toggle:
        page.click(f'[data-action="togglePerson"][data-id="{pid}"]')
    if weights:
        page.click('[data-action="toggleWeights"]')
        for pid, n in weights.items():
            for _ in range(n - 1):
                page.click(f'[data-action="weight"][data-id="{pid}"][data-delta="1"]')
    page.click("#entryForm button[type=submit]")


srv = serve()
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ===== 1. Version 1 anlegen, dann auf Version 2 umsteigen =====
    ctxS, S = new_device(browser, "Alex")
    S.goto(f"{ORIGIN}/")
    if APP_V1:
        S.fill("#owner", "org"); S.fill("#repo", "haushalt-daten"); S.fill("#token", T_HOME)
        S.click("#connectForm button[type=submit]")
        S.fill("#n1", "Alex"); S.fill("#n2", "Sam")
        S.click("#initForm button[type=submit]")
    else:
        S.fill("#glabel", "Haushalt"); S.fill("#owner", "org"); S.fill("#repo", "haushalt-daten"); S.fill("#token", T_HOME)
        S.click("#connectForm button[type=submit]")
        S.fill("#iname", "Haushalt"); S.fill("#n1", "Alex"); S.fill("#nOthers", "Sam")
        S.click("#initForm button[type=submit]")
    S.fill("#amount", "42,50")
    S.click('[data-action="cat"][data-id="lebensmittel"]')
    S.click("#entryForm button[type=submit]")
    wait_synced(S)
    assert len(entries("haushalt-daten")) == 1

    SERVE["dir"] = APP_V2
    S.reload()
    expect(S.locator("#title")).to_contain_text("Haushalt")
    expect(S.locator("#amount")).to_be_visible()
    S.click('[data-tab="balance"]')
    expect(S.locator(".big").first).to_have_text(re.compile(r"21,25"))
    print("Umstieg v1 -> v2: ok")

    # ===== 2. Reisegruppe mit 12 Personen anlegen =====
    S.click("#title")
    S.click('summary:has-text("eigenem Token")')
    S.fill("#glabel", ""); S.fill("#owner", "org"); S.fill("#repo", "reise-2027"); S.fill("#token", T_TRIP)
    S.click("#connectForm button[type=submit]")
    expect(S.locator("#initForm")).to_be_visible()
    S.fill("#iname", "Reise 2027")
    S.select_option("#ipreset", "reise")
    S.fill("#n1", "Alex")
    S.fill("#nOthers", "Sam, Ben, Carla, Dana, Emil, Finn, Greta, Hugo, Ida, Jan, Kim")
    S.screenshot(path=f"{SHOTS}/v2_01_init.png", full_page=True)
    S.click("#initForm button[type=submit]")
    expect(S.locator("#title")).to_contain_text("Reise 2027")
    cfg = json.loads(repos["reise-2027"].files["config.json"])
    assert len(cfg["people"]) == 12 and cfg["schema"] == 2

    # Yen-Ausgabe für alle, Kurs von Hand
    S.select_option("#currency", "JPY")
    S.fill("#rate", "162,5")
    S.fill("#amount", "12.340")
    expect(S.locator("#conv")).to_have_text(re.compile(r"75,94"))
    S.click('[data-action="cat"][data-id="essen"]')
    S.fill("#note", "Abendessen für alle")
    S.screenshot(path=f"{SHOTS}/v2_02_capture_jpy.png", full_page=True)
    S.click("#entryForm button[type=submit]")
    wait_synced(S)
    e = list(entries("reise-2027").values())[0]
    assert e["amount"] == 7594 and e["original"] == {"currency": "JPY", "amount": 12340, "rate": 162.5}, e
    assert len([w for w in e["split"].values() if w > 0]) == 12
    assert json.loads(repos["reise-2027"].files["config.json"])["rates"] == {"JPY": 162.5}

    # Kurs holen (EZB, simuliert) – Formular behält Währung
    S.click('[data-action="fetchRate"]')
    expect(S.locator("#rate")).to_have_value("163,2")

    # Ausgabe nur für 4 Personen, Sam doppelt gewichtet
    S.click('[data-action="allPeople"][data-on="0"]')
    add_expense(S, "8000", "tickets", "Museum", toggle=("p1", "p2", "p3", "p4"), weights={"p2": 2})
    wait_synced(S)
    museum = [x for x in entries("reise-2027").values() if x["note"] == "Museum"][0]
    assert museum["split"]["p2"] == 2 and museum["split"]["p1"] == 1 and museum["split"]["p5"] == 0, museum["split"]

    # ===== 3. Einladungslink, Beitritt von Ben und einer neuen Person =====
    S.click('[data-tab="settings"]')
    ctxS.grant_permissions(["clipboard-read", "clipboard-write"], origin=ORIGIN)
    S.click('[data-action="shareInvite"]')
    link = S.evaluate("navigator.clipboard.readText()")
    assert link.startswith(f"{ORIGIN}/#join="), link
    assert T_TRIP not in link  # base64-kodiert, nicht im Klartext
    print("Einladungslink:", link[:60] + "…")

    assert json.loads(repos["reise-2027"].files["config.json"])["rates"] == {"JPY": 162.5}  # Kurs-Abruf ändert Gruppenkurs nicht
    ctxB, B = new_device(browser, "Ben")
    B.goto(link)
    expect(B.locator(".card.invite")).to_contain_text("Reise 2027")
    assert "#join" not in B.url, "Schlüssel bleibt in der Adresszeile"
    B.screenshot(path=f"{SHOTS}/v2_03_invite.png", full_page=True)
    B.click('[data-action="joinInvite"]')
    expect(B.locator("#meSelect")).to_be_visible()
    B.select_option("#meSelect", "p3")
    add_expense(B, "60000", "unterkunft", "Hotel", paid="p3", currency="JPY")
    wait_synced(B)
    hotel = [x for x in entries("reise-2027").values() if x["note"] == "Hotel"][0]
    assert hotel["paid_by"] == "p3" and hotel["original"]["rate"] == 162.5, hotel  # Gruppenkurs als Vorschlag

    ctxZ, Z = new_device(browser, "Zoe")
    Z.goto(link)
    Z.click('[data-action="joinInvite"]')
    Z.fill("#newMe", "Zoe")
    Z.click("#addMeForm button[type=submit]")
    wait_synced(Z)
    cfg = json.loads(repos["reise-2027"].files["config.json"])
    assert cfg["people"][-1] == {"id": "p13", "name": "Zoe"}, cfg["people"][-1]
    assert cfg["rates"] == {"JPY": 162.5}  # Zoes Config-Änderung hat nichts überschrieben

    # Gruppen-Token kommt nicht an den Haushalt heran
    Z.evaluate("""fetch('https://api.github.com/repos/org/haushalt-daten', {headers: {Authorization: 'Bearer github_pat_trip_group_0002'}}).then(r => window.__home = r.status)""")
    Z.wait_for_timeout(300)
    assert Z.evaluate("window.__home") == 404

    # ===== 4. Saldo und Ausgleich bei 13 Personen =====
    S.click('[data-action="sync"]'); wait_synced(S)
    S.click('[data-tab="balance"]')
    n_transfers = S.locator(".transfer").count()
    assert 1 <= n_transfers <= 12, n_transfers
    S.screenshot(path=f"{SHOTS}/v2_04_balance.png", full_page=True)
    first = S.locator(".transfer").first
    first.locator('[data-action="settle"]').click()
    wait_synced(S)
    expect(S.locator(".transfer")).to_have_count(n_transfers - 1)
    print(f"Ausgleich: {n_transfers} Zahlungen vorgeschlagen, eine gebucht")

    # ===== 5. Angriff: präparierte Dateien direkt ins Repo schreiben =====
    trip = repos["reise-2027"]
    xss = '<img src=x onerror="window.__pwned=1">'
    trip.files["entries/2027/04/20270401T000000Z-p3-aaaaaa.json"] = json.dumps({  # gültig, aber HTML im Text
        "schema": 2, "type": "expense", "date": TODAY, "amount": 100, "category": "essen",
        "note": xss, "paid_by": "p3", "split": {"p3": 1}})
    trip.files["entries/2027/04/20270401T000001Z-p3-bbbbbb.json"] = json.dumps({  # Payload im Split
        "schema": 2, "type": "expense", "date": TODAY, "amount": 100, "category": "essen",
        "note": "x", "paid_by": "p3", "split": {"p3": '50"><img src=x onerror="window.__pwned=2">'}})
    trip.files["entries/2027/04/20270401T000002Z-p3-cccccc.json"] = "{kaputt"
    trip.files["entries/2027/04/20270401T000003Z-p3-dddddd.json"] = json.dumps({  # Prototype-Pollution-Versuch
        "__proto__": {"polluted": 1}, "schema": 2, "type": "expense", "date": TODAY, "amount": 5,
        "category": "essen", "note": "proto", "paid_by": "p3", "split": {"p3": 1}})
    c = json.loads(trip.files["config.json"])
    c["people"][2]["name"] = '<script>window.__pwned=3</script>Ben'
    c["categories"][0]["icon"] = '<b>x</b>'  # 8 Zeichen: gültig, muss als Text erscheinen
    good_config = trip.files["config.json"]
    trip.files["config.json"] = json.dumps(c)

    S.click('[data-action="sync"]'); wait_synced(S)
    for tab in ["list", "balance", "stats", "settings", "capture"]:
        S.click(f'[data-tab="{tab}"]')
        S.wait_for_timeout(150)
    S.click('[data-tab="list"]')
    expect(S.locator(".item").filter(has_text=xss)).to_have_count(1)  # als Text sichtbar
    assert S.evaluate("window.__pwned") is None, "XSS ausgeführt!"
    assert S.locator("#view img").count() == 0
    assert S.evaluate("({}).polluted") is None
    S.click('[data-tab="settings"]')
    expect(S.locator("table.kv")).to_contain_text("Ungültige Dateien")
    rej = S.locator('table.kv tr:has-text("Ungültige Dateien") td').nth(1).inner_text()
    assert rej == "2", f"abgelehnt: {rej}"
    # CSP: selbst eingeschleustes Markup mit Inline-Code wird nicht ausgeführt
    S.evaluate("""document.body.insertAdjacentHTML('beforeend', '<img src=x onerror="window.__csp=1">');
                  const s = document.createElement('script'); s.textContent = 'window.__csp=2'; document.body.appendChild(s);""")
    S.wait_for_timeout(300)
    assert S.evaluate("window.__csp") is None, "CSP greift nicht"
    S.click('[data-tab="capture"]')
    expect(S.locator(".chip").filter(has_text="<b>x</b>")).to_have_count(1)
    assert any("<script>" in t for t in S.locator("#paidBy option").all_inner_texts())
    # Ungültige config.json: wird komplett abgelehnt, letzte gültige Fassung bleibt aktiv
    c["categories"][0]["icon"] = '<img src=x onerror="window.__pwned=4">'
    trip.files["config.json"] = json.dumps(c)
    S.click('[data-action="sync"]')
    expect(S.locator("#sync")).to_have_text("Sync-Fehler")
    S.click('[data-tab="balance"]')
    assert S.locator(".transfer").count() >= 1 and S.evaluate("window.__pwned") is None
    trip.files["config.json"] = good_config
    S.click('[data-action="sync"]'); wait_synced(S)
    print("Angriffe abgewehrt: HTML als Text, 2 Dateien verworfen, ungültige Config abgelehnt, CSP blockiert Inline-Code")
    # aufräumen
    for k in [k for k in trip.files if k.startswith("entries/2027/04/")]:
        del trip.files[k]

    # ===== 6. Gruppen wechseln, Backup, Offline =====
    S.click("#title")
    S.screenshot(path=f"{SHOTS}/v2_05_groups.png", full_page=True)
    S.click('[data-action="switchGroup"]:has-text("Haushalt")')
    expect(S.locator("#title")).to_contain_text("Haushalt")
    expect(S.locator(".person")).to_have_count(0)  # Paar-Modus
    expect(S.locator('[data-action="mode"]')).to_have_count(4)
    S.click("#title")
    S.click('[data-action="switchGroup"]:has-text("Reise")')
    expect(S.locator(".person")).to_have_count(13)
    S.screenshot(path=f"{SHOTS}/v2_06_capture_people.png", full_page=True)

    S.click('[data-tab="settings"]')
    with S.expect_download() as dl:
        S.click('[data-action="backup"]')
    backup = json.loads(open(dl.value.path()).read())
    assert "config.json" in backup["files"] and len(backup["files"]) >= 5
    assert T_TRIP not in json.dumps(backup), "Token im Backup!"

    state["offline"] = True
    add_expense(S, "1500", "transport", "Bus offline", currency="JPY")
    expect(S.locator("#sync")).to_contain_text("1 wartend")
    state["offline"] = False
    S.click('[data-action="sync"]'); wait_synced(S)
    assert any(x["note"] == "Bus offline" for x in entries("reise-2027").values())

    S.click('[data-tab="list"]')
    S.screenshot(path=f"{SHOTS}/v2_07_list.png", full_page=True)
    S.click('[data-tab="stats"]')
    S.screenshot(path=f"{SHOTS}/v2_08_stats.png", full_page=True)

    # Ungültiger Link
    ctxX, X = new_device(browser, "X")
    X.goto(f"{ORIGIN}/#join=Zm9vYmFyYmF6cXV4")
    expect(X.locator("p.error")).to_contain_text("ungültig")

    browser.close()
srv.shutdown()
# erwartet: leeres Repo (409), fehlender Zugriff (404), Offline-Test, CSP-Meldungen zum absichtlichen Einschleuseversuch
relevant = [e for e in errors if not any(k in e for k in ("409", "404", "ERR_INTERNET_DISCONNECTED", "Content Security Policy"))]
print("Konsolenfehler:", relevant or "keine")
print("ALLE TESTS OK" if not relevant else "FEHLER")

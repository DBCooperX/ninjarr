"""The "Report a problem" page — for the people who watch, not for the admin (REPORTS='yes').

Runs in its own container ("reports") from Dojo's image, at port 1338 and https://help.<DOMAIN>.
It knows nothing about ninjarr's settings and holds no API keys. People sign in with their Emby
login; the page lists what they watched last (Emby, with their own token) and hands a report to
the host by dropping it into /reports/queue. The host checks it (lib/reports.sh) and writes the
answer to /reports/out/<id>.json, mounted read-only here. A replacement is asked for the same way
(of the episode, its season or the whole series), also when the check found nothing.
"""
import json
import os
import re
import secrets
import socket
import threading
import time
from pathlib import Path

import requests
from flask import Flask, Response, g, jsonify, request, session
from flask.sessions import SecureCookieSessionInterface

EMBY = os.environ.get("EMBY_URL", "http://emby:8096")
QUEUE = Path(os.environ.get("REPORTS_QUEUE", "/reports/queue"))
OUT = Path(os.environ.get("REPORTS_OUT", "/reports/out"))
OWN = Path(os.environ.get("REPORTS_PAGE", "/reports/page"))
HERE = Path(__file__).parent
T = 8

LANGUAGE = os.environ.get("PREFERRED_LANGUAGE", "German")
LOCK_AFTER, LOCK_MIN = 5, 15
SIGNED_IN_DAYS = 30
RECHECK = 60            # seconds before Emby is asked again whether a sign-in still holds
ID = re.compile(r"[0-9a-f]{1,32}")
REPORT_ID = re.compile(r"[0-9a-f]{16}")
KINDS = ("stops", "language", "wrong")
SCOPES = ("episode", "season", "series")

app = Flask(__name__, static_folder=None)


def secret_key():
    f = OWN / "secret-key"
    try:
        return f.read_text().strip()
    except OSError:
        OWN.mkdir(parents=True, exist_ok=True)
        k = secrets.token_hex(32)
        f.write_text(k)
        os.chmod(f, 0o600)
        return k


_failures = {}
_caddy = {}


def from_caddy():
    hit = _caddy.get("v")
    if not hit or time.time() - hit[0] > 300:
        try:
            hit = (time.time(), socket.gethostbyname("caddy"))
        except OSError:
            hit = (time.time(), None)
        _caddy["v"] = hit
    return bool(hit[1]) and request.remote_addr == hit[1]


def client_ip():
    """The device's own address: Caddy's X-Forwarded-For is believed only from Caddy."""
    ip = request.remote_addr or "?"
    if request.headers.get("X-Forwarded-For") and from_caddy():
        ip = request.headers["X-Forwarded-For"].split(",")[0].strip()
    return ip


class Sessions(SecureCookieSessionInterface):
    """Over HTTPS (through Caddy) the cookie is marked Secure, so a browser never sends it unencrypted."""
    def get_cookie_secure(self, app):
        return request.headers.get("X-Forwarded-Proto") == "https" and from_caddy()


app.secret_key = secret_key()
app.session_interface = Sessions()
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Strict", SESSION_COOKIE_NAME="ninjarr_report",
                  PERMANENT_SESSION_LIFETIME=SIGNED_IN_DAYS * 86400)


# Who is signed in stays here, not in the cookie: the cookie only carries a random id. The person's
# Emby key never leaves this container, and signing out (or Emby turning the key down) ends it at once.
SIGN_INS = OWN / "sign-ins.json"
_lock = threading.Lock()


def _load():
    try:
        d = json.loads(SIGN_INS.read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


_sign_ins = _load()


def _save():
    now = time.time()
    for k in [k for k, v in _sign_ins.items() if now - v.get("at", 0) > SIGNED_IN_DAYS * 86400]:
        del _sign_ins[k]
    tmp = SIGN_INS.with_name(".sign-ins.json")
    tmp.write_text(json.dumps(_sign_ins))
    os.chmod(tmp, 0o600)
    os.replace(tmp, SIGN_INS)


def sign_in_as(uid, name, token):
    sid = secrets.token_urlsafe(32)
    with _lock:
        _sign_ins[sid] = {"uid": uid, "name": name, "token": token, "at": time.time(), "checked": time.time()}
        _save()
    session.permanent = True
    session["sid"] = sid


def sign_out():
    sid = session.pop("sid", None)
    with _lock:
        if sid and _sign_ins.pop(sid, None) is not None:
            _save()


def me():
    sid = session.get("sid")
    r = _sign_ins.get(sid) if isinstance(sid, str) else None
    if r and time.time() - r.get("at", 0) > SIGNED_IN_DAYS * 86400:
        sign_out()
        return None
    return r


def still_valid(r):
    """Emby still takes this person's key (signed out elsewhere, user disabled or deleted: it doesn't)."""
    if time.time() - r.get("checked", 0) < RECHECK:
        return True
    try:
        x = requests.get(f"{EMBY}/emby/Users/{r['uid']}", headers=emby_auth_header(r["token"]), timeout=T)
    except requests.RequestException:
        return True             # Emby down: nothing is decided here, the host asks Emby again itself
    if x.status_code in (401, 403, 404):
        return False
    r["checked"] = time.time()
    return True


def emby_auth_header(token=None):
    dev = session.get("device") or secrets.token_hex(8)
    session["device"] = dev
    h = {"X-Emby-Authorization": f'Emby Client="ninjarr reports", Device="Browser", DeviceId="{dev}", Version="1.0"'}
    if token:
        h["X-Emby-Token"] = token
    return h


def emby(path, params=None):
    """GET from Emby as the signed-in person (their own token, so they see only what they may)."""
    r = requests.get(f"{EMBY}/emby{path}", params=params, headers=emby_auth_header(g.me["token"]), timeout=T)
    if r.status_code == 401:
        sign_out()
        raise PermissionError
    r.raise_for_status()
    return r.json()


@app.before_request
def guard():
    g.me = me()
    if request.path in ("/", "/api/login", "/api/me", "/api/logout") or request.path.startswith("/static/"):
        pass
    elif not g.me:
        return jsonify(ok=False, message="Please sign in."), 401
    elif not still_valid(g.me):
        sign_out()
        return jsonify(ok=False, message="Please sign in again."), 401
    # state-changing calls must come from this page
    if request.method != "GET" and request.headers.get("X-Report") != "1":
        return jsonify(ok=False, message="Refused."), 403
    return None


@app.errorhandler(PermissionError)
def signed_out(_):
    return jsonify(ok=False, message="Please sign in again."), 401


@app.errorhandler(requests.RequestException)
def emby_down(_):
    return jsonify(ok=False, message="The media server isn't answering. Try again in a few minutes."), 503


@app.get("/api/me")
def api_me():
    return jsonify(ok=True, name=g.me["name"] if g.me else None, signed_in=bool(g.me),
                   language="" if LANGUAGE.lower() == "none" else LANGUAGE)


@app.post("/api/login")
def api_login():
    ip, now = client_ip(), time.time()
    for k in [k for k, f in _failures.items() if now - f["last"] > 86400]:
        del _failures[k]
    if len(_failures) > 10000:          # a flood from many addresses: keep the newest
        for k in sorted(_failures, key=lambda k: _failures[k]["last"])[:len(_failures) - 10000]:
            del _failures[k]
    f = _failures.get(ip)
    if f and f["until"] > now:
        left = max(1, round((f["until"] - now) / 60))
        return jsonify(ok=False, message=f"Too many wrong tries from this device. Try again in {left} minute{'s' if left != 1 else ''}."), 429
    # many devices guessing at once: every try waits a little, but nobody is locked out
    if sum(x["n"] for x in _failures.values() if now - x["last"] < 3600) >= 50:
        time.sleep(3)
    b = request.get_json(silent=True) or {}
    user, pw = str(b.get("user", ""))[:128].strip(), str(b.get("password", ""))[:256]
    try:
        r = requests.post(f"{EMBY}/emby/Users/AuthenticateByName", json={"Username": user, "Pw": pw},
                          headers=emby_auth_header(), timeout=T)
    except requests.RequestException:
        return jsonify(ok=False, message="The media server isn't answering. Try again in a few minutes."), 503
    if r.status_code != 200:
        f = _failures.setdefault(ip, {"n": 0, "last": 0, "until": 0})
        f["n"] += 1
        f["last"] = now
        time.sleep(1)
        if f["n"] % LOCK_AFTER == 0:
            f["until"] = now + LOCK_MIN * 60
            return jsonify(ok=False, message=f"That didn't match. Too many wrong tries: wait {LOCK_MIN} minutes."), 429
        return jsonify(ok=False, message="That didn't match. Use the name and password you sign in to Emby with."), 401
    _failures.pop(ip, None)
    js = r.json()
    u = js.get("User") or {}
    if not ID.fullmatch(str(u.get("Id", ""))) or not js.get("AccessToken"):
        return jsonify(ok=False, message="The media server gave an answer this page doesn't understand."), 502
    sign_in_as(u["Id"], u.get("Name") or user, js["AccessToken"])
    return jsonify(ok=True, name=u.get("Name") or user)


@app.post("/api/logout")
def api_logout():
    if g.me:
        try:
            requests.post(f"{EMBY}/emby/Sessions/Logout", headers=emby_auth_header(g.me["token"]), timeout=T)
        except requests.RequestException:
            pass
    sign_out()
    return jsonify(ok=True)


def item_view(x):
    ud = x.get("UserData") or {}
    if x.get("Type") == "Episode":
        title = x.get("SeriesName") or x.get("Name")
        sub = f"S{x.get('ParentIndexNumber') or 0:02d}E{x.get('IndexNumber') or 0:02d} · {x.get('Name') or ''}"
        art = x.get("SeriesId") if x.get("SeriesPrimaryImageTag") else x.get("Id")
    elif x.get("Type") == "Series":
        title, sub, art = x.get("Name"), "Series", x.get("Id")
    else:
        title, sub, art = x.get("Name"), str(x.get("ProductionYear") or ""), x.get("Id")
    runtime = (x.get("RunTimeTicks") or 0) / 1e7
    pos = (ud.get("PlaybackPositionTicks") or 0) / 1e7
    return {"id": x.get("Id"), "type": x.get("Type"), "title": title, "sub": sub, "art": art,
            "played": ud.get("LastPlayedDate"), "finished": bool(ud.get("Played")) and not pos,
            "stopped_min": int(pos // 60) if pos else None, "runtime_min": round(runtime / 60) if runtime else None}


FIELDS = "ProductionYear,RunTimeTicks,UserData"


@app.get("/api/recent")
def api_recent():
    """What this person played last: things they stopped partway first in line with finished ones,
    newest first."""
    uid = g.me["uid"]
    common = {"Recursive": "true", "IncludeItemTypes": "Movie,Episode", "Fields": FIELDS, "Limit": 30,
              "SortBy": "DatePlayed", "SortOrder": "Descending"}
    played = emby(f"/Users/{uid}/Items", {**common, "Filters": "IsPlayed"}).get("Items") or []
    resume = emby(f"/Users/{uid}/Items/Resume", {"Fields": FIELDS, "Limit": 20, "MediaTypes": "Video"}).get("Items") or []
    seen, out = set(), []
    for x in sorted(played + resume, key=lambda x: (x.get("UserData") or {}).get("LastPlayedDate") or "", reverse=True):
        if x.get("Id") in seen or x.get("Type") not in ("Movie", "Episode"):
            continue
        seen.add(x.get("Id"))
        out.append(item_view(x))
    return jsonify(ok=True, items=out[:30])


@app.get("/api/search")
def api_search():
    q = request.args.get("q", "").strip()[:80]
    if len(q) < 2:
        return jsonify(ok=True, items=[])
    js = emby(f"/Users/{g.me['uid']}/Items", {"Recursive": "true", "IncludeItemTypes": "Movie,Series", "SearchTerm": q,
                                                 "Fields": FIELDS, "Limit": 20})
    return jsonify(ok=True, items=[item_view(x) for x in js.get("Items") or []])


@app.get("/api/series/<sid>")
def api_series(sid):
    if not ID.fullmatch(sid):
        return jsonify(ok=False), 404
    js = emby(f"/Shows/{sid}/Episodes", {"UserId": g.me["uid"], "Fields": FIELDS + ",SeriesPrimaryImageTag"})
    return jsonify(ok=True, items=[item_view(x) for x in js.get("Items") or []])


@app.get("/api/art/<item_id>")
def api_art(item_id):
    if not ID.fullmatch(item_id):
        return Response(status=404)
    try:
        r = requests.get(f"{EMBY}/emby/Items/{item_id}/Images/Primary", params={"maxHeight": 300, "quality": 80},
                         headers=emby_auth_header(g.me["token"]), timeout=T)
    except requests.RequestException:
        return Response(status=404)
    if r.status_code != 200 or not r.headers.get("Content-Type", "").startswith("image/"):
        return Response(status=404)
    return Response(r.content, mimetype=r.headers["Content-Type"], headers={"Cache-Control": "private, max-age=86400"})


def own_reports():
    out = []
    for f in OUT.glob("*.json") if OUT.exists() else []:
        try:
            r = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(r, dict) and r.get("user") == g.me["uid"]:
            out.append(r)
    return sorted(out, key=lambda r: -(r.get("at") or 0))


def queued(uid):
    n = 0
    for f in QUEUE.glob("*") if QUEUE.exists() else []:
        try:
            n += json.loads(f.read_text()).get("user") == uid
        except (OSError, ValueError):
            pass
    return n


def hand_in(req):
    QUEUE.mkdir(parents=True, exist_ok=True)
    name = f"{req['id']}-{req['action']}"
    tmp = QUEUE / f".{name}"
    tmp.write_text(json.dumps(req))
    os.replace(tmp, QUEUE / name)


REPLACING_STALE = 1800  # lib/reports.sh REPORT_REPLACING_STALE: a replace that never finished


def settled(r):
    """A report whose replace was cut off mid-way (the host went down) counts as failed: it may be tried again."""
    if r.get("status") == "replacing" and r.get("replacing_at") and time.time() - r["replacing_at"] > REPLACING_STALE:
        r = dict(r, status="failed")
    return r


def public(r):
    """A report as its author sees it (no file links)."""
    keep = ("id", "item", "kind", "note", "at", "title", "status", "verdict", "findings", "replaceable", "replaced_at", "app",
            "type", "season", "series", "scope", "replaced_n", "manual_n", "replacing_at")
    r = settled(r)
    return {k: r.get(k) for k in keep}


@app.get("/api/reports")
def api_reports():
    return jsonify(ok=True, reports=[public(r) for r in own_reports()[:20]])


@app.post("/api/report")
def api_report():
    b = request.get_json(silent=True) or {}
    item, kind = str(b.get("item", "")), str(b.get("kind", ""))
    note = re.sub(r"[\x00-\x1f]", " ", str(b.get("note", "")))[:300].strip()
    if not ID.fullmatch(item) or kind not in KINDS:
        return jsonify(ok=False, message="Pick a title and what went wrong."), 400
    if kind == "language" and LANGUAGE.lower() == "none":
        return jsonify(ok=False, message="This server has no preferred language, so that can't be checked."), 400
    uid, day = g.me["uid"], time.time() - 86400
    mine = own_reports()
    open_one = next((r for r in mine if r.get("item") == item and r.get("kind") == kind
                     and r.get("status") in ("checking", "waiting") and (r.get("at") or 0) >= day), None)
    if open_one:
        return jsonify(ok=True, id=open_one["id"])
    try:
        emby(f"/Users/{uid}/Items/{item}")      # only something this person can see in Emby
    except requests.HTTPError:
        return jsonify(ok=False, message="That title isn't in your library any more."), 404
    rid = secrets.token_hex(8)
    hand_in({"action": "check", "id": rid, "user": uid, "item": item, "kind": kind, "note": note})
    return jsonify(ok=True, id=rid)


@app.get("/api/report/<rid>")
def api_report_get(rid):
    if not REPORT_ID.fullmatch(rid):
        return jsonify(ok=False), 404
    try:
        r = json.loads((OUT / f"{rid}.json").read_text())
    except (OSError, ValueError):
        # handed in, the host hasn't written anything yet
        pending = any(QUEUE.glob(f"{rid}-*")) if QUEUE.exists() else False
        return jsonify(ok=True, report={"id": rid, "status": "queued" if pending else "checking"})
    if r.get("user") != g.me["uid"]:
        return jsonify(ok=False), 404
    r = settled(r)
    if r.get("status") in ("done", "waiting", "failed", "no_language") and any(QUEUE.glob(f"{rid}-replace")):
        r["status"] = "replacing"
    return jsonify(ok=True, report=public(r))


@app.post("/api/report/<rid>/replace")
def api_report_replace(rid):
    if not REPORT_ID.fullmatch(rid):
        return jsonify(ok=False), 404
    try:
        r = json.loads((OUT / f"{rid}.json").read_text())
    except (OSError, ValueError):
        return jsonify(ok=False, message="That report isn't checked yet."), 409
    if r.get("user") != g.me["uid"]:
        return jsonify(ok=False), 404
    r = settled(r)
    # whatever the check found: the person who watched it may want another copy anyway
    if r.get("status") not in ("done", "waiting", "failed", "no_language"):
        return jsonify(ok=False, message="This one is already being taken care of."), 409
    b = request.get_json(silent=True) or {}
    scope = str(b.get("scope") or "episode")
    if scope not in SCOPES or (scope != "episode" and r.get("type") != "Episode"):
        return jsonify(ok=False, message="Pick what to replace."), 400
    hand_in({"action": "replace", "id": rid, "user": g.me["uid"], "scope": scope})
    return jsonify(ok=True)


PAGE = (HERE / "templates" / "report.html").read_text()
STATIC = {"logo.png", "favicon.png", "apple-touch-icon.png", "mark.png"}


@app.get("/")
def index():
    return Response(PAGE, mimetype="text/html", headers={"Cache-Control": "no-cache"})


@app.get("/static/<name>")
def static_file(name):
    if name not in STATIC:
        return Response(status=404)
    return Response((HERE / "static" / name).read_bytes(), mimetype="image/png", headers={"Cache-Control": "public, max-age=86400"})


@app.after_request
def headers(r):
    r.headers.setdefault("X-Frame-Options", "DENY")
    r.headers.setdefault("X-Content-Type-Options", "nosniff")
    r.headers.setdefault("Referrer-Policy", "same-origin")
    return r


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5001, threaded=True)

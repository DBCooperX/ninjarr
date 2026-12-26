"""Dojo — ninjarr's control panel.

Runs in a container on the home network. It reads and edits ninjarr.env directly (ninjarr's
folder is mounted at /ninjarr) and talks to the apps over the ninjarr network. Anything that needs
the host — building, re-wiring, restarting, backups, updates — is queued as a job in
/ninjarr/.state/jobs/queue and run by `bootstrap.sh run-jobs` on the host.

Before ninjarr.env is complete it serves the first-run setup, unlocked by the code the terminal
shows. After that it asks for the ninjarr login.

This file starts it and serves the page, the apps' addresses and icons, and the health checks. The rest
is by subject: login, jobs, settings (probe: their Test buttons), library, titlepage, watching, live
(open pages update), notify (push), backups, versions.
"""
import hashlib
import json
import re
import sys
import threading
from pathlib import Path

import requests
from flask import Flask, Response, abort, jsonify, request, send_file, session

import backups
import history
import jobs
import library
import live
import login
import notify
import probe
import settings
import sysstats
import titlepage
import versions
import watching
import web
from aiostreams import _aio, aio_get
from common import APPS, STATE, _cache, cached, call, check, env_read, host_status, key_for, parallel, setup_mode
from health import health_checks, shared_health

app = Flask(__name__, static_folder=None)
login.protect(app)
for part in (jobs, settings, probe, library, titlepage, watching, live, notify, backups, versions):
    app.register_blueprint(part.bp)
app.after_request(web.headers)

HERE = Path(__file__).parent
# changes whenever Dojo's page or code changes, so an open tab can tell it's out of date
BUILD = hashlib.sha1(b"".join(f.read_bytes() for f in (
    *sorted(HERE.glob("*.py")), HERE / "templates/index.html", *sorted(HERE.glob("static/*.js")), HERE / "static/dojo.css"))).hexdigest()[:12]
PAGE = (HERE / "templates" / "index.html").read_text().replace("{{BUILD}}", BUILD)
STATIC_FILES = {"dojo.css", *(f.name for f in HERE.glob("static/*.js")), "logo.png", "mark.png", "badge.png", "favicon.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png",
                "icon-maskable.png", "manifest.webmanifest"}


@app.get("/")
def index():
    r = Response(PAGE, mimetype="text/html")
    r.headers["Cache-Control"] = "no-cache"   # always ask, so an update shows up on the next load
    return r


@app.get("/static/<path:name>")
def static_file(name):
    return web.static_answer(name, STATIC_FILES)


# The installed app's service worker; it must sit at the root to cover the whole page
@app.get("/sw.js")
def service_worker():
    r = send_file(HERE / "static" / "sw.js", mimetype="text/javascript")
    r.headers["Cache-Control"] = "no-cache"
    return r


@app.get("/api/session")
def api_session():
    env = env_read()
    hs = host_status() or {}
    ip = str(hs.get("lan_ip") or "")
    return jsonify(setup=setup_mode(env), authed=login.authed(), user=session.get("user"),
                   version=versions.ninjarr_version(), build=BUILD,
                   lan_ip=ip if re.fullmatch(r"^[0-9]{1,3}(\.[0-9]{1,3}){3}", ip) else None)


@app.get("/api/host")
def api_host():
    return jsonify(ok=True, host=host_status())


@app.get("/api/apps")
def api_apps():
    """The mission report's list: each app's port on the home network, plus its public name
    when Caddy serves it. The page builds the LAN links from the address it was opened with."""
    env = env_read()
    domain = env.get("DOMAIN", "").strip()
    iptv = env.get("IPTV", "no") == "yes"
    # each app's own icon, as the app itself serves it (nothing copied into ninjarr)
    # in the order of the chain on Home: request → search → grab → stream → play
    rows = [
        ("Dojo", 1337, "this page", "dojo" if env.get("DOJO_HTTPS") == "yes" else None),
        ("Seerr", 5055, "ask for movies and shows", "request"),
        ("Prowlarr", 9696, "searches your indexers", None),
        ("Sonarr", 8989, "finds and fetches shows", None),
        ("Radarr", 7878, "finds and fetches movies", None),
        ("AIOStreams", 3000, "streams files from usenet", "stream"),
    ]
    if iptv:
        rows.append(("Dispatcharr", 9191, "live TV channels", None))
    rows += [("Emby", 8096, "watch everything", "emby"), ("Bazarr", 6767, "fetches subtitles", None)]
    if env.get("REPORTS", "no") == "yes":
        rows.append(("Report a problem", 1338, "for the people who watch", "help"))
    apps = [{"name": n, "port": p, "job": j,
             "icon": "/static/icon-192.png" if n in ("Dojo", "Report a problem") else f"/api/appicon/{n.lower()}",
             "remote": f"https://{sub}.{domain}" if sub and domain else None, "home_only": sub in ("dojo", "stream")}
            for n, p, j, sub in rows]
    return jsonify(ok=True, domain=domain, iptv=iptv, user=env.get("ADMIN_USER", ""), apps=apps)


# each app's own icon, as the app itself serves it (nothing copied into ninjarr). Dojo passes it on,
# so the icons also show when Dojo is opened over HTTPS, where a browser blocks images from http://.
APP_ICONS = {"seerr": "/apple-touch-icon.png", "prowlarr": "/Content/Images/logo.svg", "sonarr": "/Content/Images/logo.svg",
             "radarr": "/Content/Images/logo.svg", "aiostreams": "/logo.png", "dispatcharr": "/static/logo.png",
             "emby": "/web/favicon.ico", "bazarr": "/images/logo128.png"}


@app.get("/api/appicon/<name>")
def api_appicon(name):
    if name not in APP_ICONS:
        abort(404)

    def fetch():
        try:
            r = requests.get(APPS[name] + APP_ICONS[name], timeout=5)
        except requests.RequestException:
            return None
        ctype = r.headers.get("Content-Type", "").split(";")[0]
        return (ctype, r.content) if r.ok and ctype.startswith("image/") else None
    got = cached(f"appicon-{name}", 86400, fetch)
    if not got:
        _cache.pop(f"appicon-{name}", None)      # the app may just be starting: ask again next time
        abort(404)
    resp = Response(got[1], mimetype=got[0])
    resp.headers["Cache-Control"] = "private, max-age=86400"
    return resp


@app.get("/api/system")
def api_system():
    """Server: the VM's own numbers (not the streaming ones)."""
    window = request.args.get("window", "24h")
    return jsonify(sysstats.page(STATE, host_status(), "7d" if window == "7d" else "24h"))


@app.get("/api/health")
def api_health():
    return jsonify(checks=shared_health())


# Every address of another app that Dojo and ninjarr read from, tried as it is used. An update
# that moves or drops one breaks a page quietly (AIOStreams 2.39 moved its library list, and Dojo
# said "AIOStreams didn't answer"), so ./bootstrap.sh doctor asks this, and the nightly version bot
# runs doctor on every new version: a version that moves one doesn't pass. Only what Dojo reads
# without an id; setup's own calls already run in the bot's full install.
CONTRACT = {
    "sonarr": ["/api/v3/health", "/api/v3/series", "/api/v3/rootfolder", "/api/v3/qualityprofile", "/api/v3/downloadclient",
               "/api/v3/queue?pageSize=1", "/api/v3/history?pageSize=1", "/api/v3/history/since?date=2000-01-01T00:00:00Z",
               "/api/v3/wanted/missing?pageSize=1"],
    "radarr": ["/api/v3/health", "/api/v3/movie", "/api/v3/rootfolder", "/api/v3/qualityprofile", "/api/v3/downloadclient",
               "/api/v3/queue?pageSize=1", "/api/v3/history?pageSize=1", "/api/v3/history/since?date=2000-01-01T00:00:00Z"],
    "prowlarr": ["/api/v1/indexer", "/api/v1/indexerstatus"],
    "bazarr": ["/api/system/settings"],
    "emby": ["/emby/System/Info", "/emby/System/Info/Public", "/emby/System/Configuration",
             "/emby/System/Configuration/encoding", "/emby/System/Configuration/livetv", "/emby/Users",
             "/emby/Sessions", "/emby/Library/VirtualFolders", "/emby/System/ActivityLog/Entries?StartIndex=0&Limit=1",
             "/emby/LiveTv/Channels?Limit=1", "/emby/Items?Recursive=true&IncludeItemTypes=Movie&Limit=1&Fields=Path,MediaSources"],
    "seerr": ["/api/v1/settings/public", "/api/v1/request?take=1&skip=0&sort=added"],
    "aiostreams": ["/engine/status", "/engine/library?kind=usenet&origins=arr&states=ready&limit=1", "/usenet/stats?window=24h"],
}


def api_contract(env):
    """One check per app: each address in CONTRACT answers with JSON. A missing one is named."""
    def one(app_, path):
        try:
            if app_ == "aiostreams":
                if _aio["s"] is None:
                    return "can't sign in"
                r = _aio["s"].get(APPS["aiostreams"] + "/api/v1/dashboard" + path, timeout=30, allow_redirects=False)
            else:
                r = call(app_, path, env, timeout=30)
            if not r.ok:
                return f"HTTP {r.status_code}"
            r.json()
            return None
        except ValueError:
            return "not JSON"
        except requests.RequestException as e:
            return type(e).__name__
    out = []
    aio_get("/engine/status", env)          # signs in to AIOStreams once
    apps = [a for a in CONTRACT if a != "seerr" or key_for("seerr", env)]
    got = parallel({a: (lambda a=a: [(p, one(a, p)) for p in CONTRACT[a]]) for a in apps})
    for a in apps:
        bad = [f"{p.split('?')[0]} ({why})" for p, why in got[a] if why]
        out.append(check("Addresses ninjarr uses", sysstats.nice(a), "fail" if bad else "ok",
                         f"{len(CONTRACT[a]) - len(bad)} of {len(CONTRACT[a])} answer"
                         + (f"; gone or changed: {', '.join(bad)}" if bad else "")))
    return out


if __name__ == "__main__" and sys.argv[1:] == ["checks"]:
    # ./bootstrap.sh doctor asks this, so the terminal and Dojo check the apps the same way
    _env = env_read()
    print(json.dumps(health_checks(_env) + api_contract(_env)))
    sys.exit(0)

if __name__ == "__main__":
    # always on: before setup there's simply nothing playing to record
    notify.start()
    history.Recorder(notify.sample_playing, on_change=lambda: live.publish({"src": "play", "toast": None}), backfill=watching.emby_log_plays).start()
    threading.Thread(target=versions.check_upstream, daemon=True, name="upstream").start()
    web.serve(app, 5000, live.THREADS)

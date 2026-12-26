"""What every part of Dojo shares: where ninjarr's files are, ninjarr.env, the host's status file,
calls to the apps, the health-check row, a small cache, and the backups Dojo can see."""
import contextvars
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

import requests
from flask import g, has_request_context


# where compose/stack.yml mounts them; the tests point them at a made-up server
ROOT = Path(os.environ.get("NINJARR_DIR", "/ninjarr"))


ENV_FILE = ROOT / "ninjarr.env"


STATE = ROOT / ".state"


JOBS = STATE / "jobs"


DATA = Path(os.environ.get("DATA_DIR", "/data"))


OWN = Path(os.environ.get("DOJO_DIR", "/dojo-data"))      # what Dojo keeps itself: the watch history, posters, who gets push messages


T = 6  # seconds, for calls to the apps


APPS = {
    "sonarr": "http://sonarr:8989", "radarr": "http://radarr:7878", "prowlarr": "http://prowlarr:9696",
    "bazarr": "http://bazarr:6767", "emby": "http://emby:8096", "seerr": "http://seerr:5055",
    "aiostreams": "http://aiostreams:3000", "dispatcharr": "http://dispatcharr:9191",
}


SERVICES = ["aiostreams", "prowlarr", "sonarr", "radarr", "bazarr", "emby", "seerr", "dojo", "dispatcharr", "caddy", "reports"]


ENV_LINE = re.compile(r"^([A-Z0-9_]+)='(.*)'\s*(#.*)?$")


# Dojo can't write ninjarr's folder (it's mounted read-only). Settings it changes go to its own
# folder as proposals; the host merges them into ninjarr.env (lib/core.sh: adopt_dojo_settings),
# only for the keys below and only with values of the right shape. Until then Dojo reads them on top.
DOJO_STATE = STATE / "dojo"


PENDING = DOJO_STATE / "ninjarr.env"


DOJO_KEYS = {"TZ", "ADMIN_USER", "ADMIN_PASSWORD", "USENET_PROVIDERS", "INDEXERS", "PREFERRED_LANGUAGE", "REQUIRE_LANGUAGE",
             "LANGUAGE_WAIT_MINUTES", "OPENSUBTITLES_USER", "OPENSUBTITLES_PASS", "IPTV", "IPTV_TYPE", "IPTV_URL", "IPTV_USER",
             "IPTV_PASS", "IPTV_EPG_URL", "IPTV_MAX_STREAMS", "DISCORD_WEBHOOK", "DOMAIN", "DOJO_HTTPS", "AUTO_REBOOT",
             "ACME_EMAIL", "BACKUP_KEEP", "BACKUP_SCHEDULE", "DISPATCHARR_API_KEY", "PROXY_SITES", "REPORTS", "AUTO_REPLACE"}


def env_parse(f):
    env = {}
    try:
        for line in f.read_text().splitlines():
            m = ENV_LINE.match(line)
            if m:
                env[m.group(1)] = m.group(2)
    except OSError:
        pass
    return env


def env_read():
    # read once per request (the guard, the handler and its helpers all ask)
    if has_request_context() and "env" in g:
        return dict(g.env)
    env = env_parse(ENV_FILE)
    env.update({k: v for k, v in env_parse(PENDING).items() if k in DOJO_KEYS})
    if has_request_context():
        g.env = env
    return dict(env)


def env_write(updates):
    """Proposes new values for the host to take over (see above)."""
    for k, v in updates.items():
        if k not in DOJO_KEYS:
            raise ValueError(f"{k} can't be changed from Dojo")
        if "'" in str(v) or "\n" in str(v):
            raise ValueError(f"{k}: single quotes and line breaks can't be stored")
    pending = env_parse(PENDING)
    pending.update({k: str(v) for k, v in updates.items()})
    DOJO_STATE.mkdir(parents=True, exist_ok=True)
    tmp = DOJO_STATE / ".ninjarr.env.new"
    tmp.write_text("".join(f"{k}='{v}'\n" for k, v in pending.items()))
    os.chmod(tmp, 0o600)
    os.replace(tmp, PENDING)
    if has_request_context():
        g.pop("env", None)


def login_behind():
    """The apps that didn't take a changed password yet, noted by the host (lib/core.sh, login_settle)."""
    try:
        return (STATE / "login-behind").read_text().split()
    except OSError:
        return []


def setup_mode(env=None):
    env = env if env is not None else env_read()
    return env.get("USENET_PROVIDERS", "") in ("", "[]")


def host_status():
    """The VM's update status, written by the host every 5 minutes (bootstrap.sh host-status)."""
    try:
        hs = json.loads((STATE / "host.json").read_text())
    except (OSError, ValueError):
        return None
    # Written before the VM last started (the host refreshes it a few seconds after boot): any restart
    # it asked for has happened, since what asks for one lives in /run, which a restart empties.
    if not isinstance(hs, dict):
        return None
    booted = time.time() - uptime()
    if hs.get("written", booted) < booted:
        hs.update(reboot_required=False, reboot_packages=[])
    return hs


def uptime():
    """Seconds since the VM started (the VM's own, also inside a container)."""
    try:
        with open("/proc/uptime") as f:
            return float(f.read().split()[0])
    except (OSError, ValueError):
        return 1e9


def key_for(name, env):
    if name == "sonarr": return {"X-Api-Key": env.get("SONARR_API_KEY", "")}
    if name == "radarr": return {"X-Api-Key": env.get("RADARR_API_KEY", "")}
    if name == "prowlarr": return {"X-Api-Key": env.get("PROWLARR_API_KEY", "")}
    if name == "emby": return {"X-Emby-Token": env.get("EMBY_API_KEY", "")}
    if name == "bazarr":
        return {"X-API-KEY": env.get("BAZARR_API_KEY", "")}        # saved by bootstrap.sh (wire_bazarr)
    if name == "seerr":
        f = DATA / "appdata/seerr/settings.json"
        try:
            return {"X-Api-Key": json.loads(f.read_text())["main"]["apiKey"]}
        except (OSError, KeyError, ValueError):
            return {}
    return {}


def call(name, path, env, method="GET", **kw):
    return requests.request(method, APPS[name] + path, headers=key_for(name, env), timeout=kw.pop("timeout", T), **kw)


# The apps that didn't answer while something was being worked out: an empty list from an app that is
# down isn't "nothing there". cached() starts the note, no_answer() adds to it, silent_apps() reads it.
_silent = contextvars.ContextVar("silent", default=None)


def no_answer(name):
    seen = _silent.get()
    if seen is not None:
        seen.add(name)


def silent_apps():
    return sorted(_silent.get() or ())


def get_json(name, path, env, default=None):
    try:
        r = call(name, path, env)
        if r.ok:
            return r.json()
        if r.status_code != 404:      # 404 is an answer: there's no such thing there
            no_answer(name)
    except (requests.RequestException, ValueError):
        no_answer(name)
    return default


# Independent calls to the apps run side by side, so a page waits for the slowest call, not for all
# of them in a row. Only ever used one level deep: a task given to the pool never uses the pool itself.
def plural(n, one):
    return f"{n} {one}" + ("" if n == 1 else "s")


_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="fetch")


def parallel(jobs):
    """{key: fn} → {key: fn()}, run at once."""
    futures = {k: _pool.submit(contextvars.copy_context().run, fn) for k, fn in jobs.items()}
    return {k: f.result() for k, f in futures.items()}


def check(group, label, status, detail="", fix=None, todo=None):
    """One health check. LABEL names what's checked; TODO says what's wrong with it, for the to-do list."""
    return {"group": group, "label": label, "status": status, "detail": detail, "fix": fix, **({"todo": todo} if todo and status not in ("ok", "note") else {})}


# Players whose quality note the admin dismissed (a TV they can't change, a guest's phone…):
# "device|app" keys, kept by Dojo itself
QUALITY_DISMISSED = DOJO_STATE / "quality-dismissed.json"


def player_key(p):
    return f"{p.get('device') or ''}|{p.get('app') or ''}"


def quality_dismissed():
    try:
        return set(json.loads(QUALITY_DISMISSED.read_text()))
    except (OSError, ValueError, TypeError):
        return set()


def set_quality_dismissed(key, on):
    keys = quality_dismissed()
    (keys.add if on else keys.discard)(key)
    DOJO_STATE.mkdir(parents=True, exist_ok=True)
    tmp = DOJO_STATE / ".quality-dismissed.json"
    tmp.write_text(json.dumps(sorted(keys)))
    os.replace(tmp, QUALITY_DISMISSED)


BACKUP_NAME = re.compile(r"^ninjarr-\d{8}-\d{6}\.tar\.gz$")


DRIVE_NAME = re.compile(r"^ninjarr-\d{8}-\d{6}\.tar\.gz(\.gpg)?$")


def backup_path(env):
    host_dir = env.get("BACKUP_DIR") or f"{env.get('NINJARR_DATA', '/opt/ninjarr')}/backups"
    data = env.get("NINJARR_DATA", "/opt/ninjarr").rstrip("/")
    if host_dir == data or host_dir.startswith(data + "/"):
        return DATA / host_dir[len(data):].lstrip("/")
    return None  # outside the data folder: Dojo can't see it


def list_backups(env):
    d = backup_path(env)
    if not d or not d.is_dir():
        return []
    out = []
    for f in sorted(d.glob("ninjarr-*.tar.gz"), key=lambda p: p.stat().st_mtime, reverse=True):
        if BACKUP_NAME.match(f.name):
            st = f.stat()
            out.append({"name": f.name, "size": st.st_size, "mtime": st.st_mtime,
                        "when": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M")})
    return out


def drive_json():
    try:
        d = json.loads((STATE / "drive.json").read_text())
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def drive_files(d):
    """ninjarr's backups on Google Drive, newest first, as drive.json last saw them."""
    files = sorted({f for f in d.get("files") or [] if isinstance(f, str) and DRIVE_NAME.match(f)}, reverse=True)
    out = []
    for f in files:
        try:
            out.append({"name": f, "mtime": datetime.strptime(f[8:23], "%Y%m%d-%H%M%S").timestamp()})
        except ValueError:
            continue
    return out


def drive_state(env):
    """The copies on Google Drive (lib/drive.sh), or None when that's not set up."""
    if env.get("DRIVE_BACKUP") != "yes":
        return None
    d = drive_json()
    out = drive_files(d)
    return {"ok": d.get("ok"), "at": d.get("at"), "message": d.get("message") or "",
            "last_ok": d.get("last_ok"), "folder": d.get("folder") or env.get("DRIVE_FOLDER") or "ninjarr-backups",
            "count": len(out), "keep": d.get("keep"), "encrypted": env.get("DRIVE_ENCRYPT", "yes") != "no",
            "has_passphrase": bool(env.get("DRIVE_PASSPHRASE")), "files": out}


_cache = {}      # key: (when, value, the apps that didn't answer)


_cache_locks, _cache_guard = {}, threading.Lock()


RETRY = 10   # seconds an answer is kept when an app it needs didn't answer: just long enough not to ask twice at once


def _hit(key, ttl):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < (min(ttl, RETRY) if hit[2] else ttl):
        for name in hit[2]:
            no_answer(name)           # whatever is built on this answer is incomplete too
        return hit
    return None


def cached(key, ttl, fn):
    hit = _hit(key, ttl)
    if hit:
        return hit[1]
    # several pages asking at once: one works it out, the others wait for its answer
    with _cache_guard:
        lock = _cache_locks.setdefault(key, threading.Lock())
    with lock:
        hit = _hit(key, ttl)
        if hit:
            return hit[1]
        seen = set()
        token = _silent.set(seen)
        try:
            val = fn()
        finally:
            _silent.reset(token)
        for name in seen:
            no_answer(name)
        _cache[key] = (time.time(), val, frozenset(seen))
        return val

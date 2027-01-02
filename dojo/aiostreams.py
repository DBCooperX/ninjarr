"""What Dojo reads from AIOStreams' own dashboard API: its library, and which indexer each release came from."""
import re
import tempfile
from pathlib import Path

import requests

import files
from common import APPS, T, get_json, no_answer
from stack import _core, ts

_aio = {"s": None}
# AIOStreams lets one address sign in only 5 times in 5 minutes, and Dojo, every check run
# (./bootstrap.sh doctor) and the version bot all come from the Dojo container. So the sign-in is
# kept here, inside the container, and every process uses the same one until AIOStreams turns it down.
SESSION_FILE = Path(tempfile.gettempdir()) / "ninjarr-aiostreams-session"
COOKIE = "aiostreams.session"


def _saved_session():
    try:
        token = SESSION_FILE.read_text().strip()
    except OSError:
        return None
    if not token:
        return None
    sess = requests.Session()
    sess.cookies.set(COOKIE, token)
    return sess


def _save_session(sess):
    token = sess.cookies.get(COOKIE)
    if not token:
        return
    try:
        files.write(SESSION_FILE, token, private=True)
    except OSError:
        pass


def _forget_session():
    _aio["s"] = None
    try:
        SESSION_FILE.unlink()
    except OSError:
        pass


def aio_get(path, env):
    """AIOStreams' dashboard API with the ninjarr login (the same as AIOStreams' admin login)."""
    for _ in range(2):
        try:
            if _aio["s"] is None:
                _aio["s"] = _saved_session()
            if _aio["s"] is None:
                sess = requests.Session()
                r = sess.post(APPS["aiostreams"] + "/api/v1/auth/login", timeout=T,
                              json={"username": env.get("ADMIN_USER", ""), "password": env.get("ADMIN_PASSWORD", "")})
                if not r.ok:
                    break
                _save_session(sess)
                _aio["s"] = sess
            r = _aio["s"].get(APPS["aiostreams"] + "/api/v1/dashboard" + path, timeout=T, allow_redirects=False)
            if r.status_code in (401, 302, 403):
                _forget_session()
                continue
            if r.ok:
                return (r.json() or {}).get("data")
        except (requests.RequestException, ValueError):
            pass
        break
    no_answer("aiostreams")
    return None


def aio_library(env, statuses, sort="added", cap=5000):
    """The releases Sonarr/Radarr took from AIOStreams in these statuses (available, degraded,
    failed), as AIOStreams' own entries: nzbHash, name, status, nzoId, nzbUrl, addedAt. None when
    AIOStreams doesn't answer. 200 a page; AIOStreams calls "available" "ready"."""
    state = {"available": "ready"}
    out, offset = [], 0
    while offset < cap:
        d = aio_get(f"/engine/library?kind=usenet&origins=arr&states={','.join(state.get(x, x) for x in statuses)}"
                    f"&sort={sort}&limit=200&offset={offset}", env)
        if d is None:
            return None
        items = d.get("items") or []
        out += [i.get("usenet") or {} for i in items]
        offset += len(items)
        if not items or offset >= (d.get("total") or 0):
            break
    return out


def aio_grabs_by_indexer(env):
    """Every release Sonarr/Radarr sent to AIOStreams, with the Prowlarr indexer it came from and
    AIOStreams' verdict (complete, missing parts, gone). Sonarr/Radarr hand AIOStreams Prowlarr's
    download link (http://prowlarr:9696/<indexer id>/download?…), so AIOStreams' own stats file
    them all under "prowlarr"; the indexer id in the link tells them apart."""
    indexers = get_json("prowlarr", "/api/v1/indexer", env, []) or []
    names = {str(i.get("id")): i.get("name") or "" for i in indexers}
    # each indexer's address, reduced once (not again for every library entry)
    by_core = {}
    for n, urls in indexer_hosts(env, indexers).items():
        for u in urls:
            if _core(u):
                by_core.setdefault(_core(u), n)
    out = []
    entries = aio_library(env, ("available", "degraded", "failed"))
    if entries is None:
        return None
    for e in entries:
        url = e.get("nzbUrl") or ""
        m = re.match(r"https?://[^/]+/(\d+)/download", url)
        name = names.get(m.group(1)) if m else None
        if not name:   # a link straight to the indexer: match its address
            name = by_core.get(_core(url))
        out.append({"indexer": (name or "").lower(), "status": e.get("status"), "added": ts(e.get("addedAt")),
                    "nzo": e.get("nzoId"), "name": e.get("name") or ""})
    return out


def indexer_hosts(env, indexers=None):
    """Prowlarr's indexers by name, with the addresses they're reached at."""
    out = {}
    for i in indexers if indexers is not None else get_json("prowlarr", "/api/v1/indexer", env, []) or []:
        urls = list(i.get("indexerUrls") or [])
        urls += [f.get("value") for f in i.get("fields") or [] if f.get("name") == "baseUrl" and isinstance(f.get("value"), str)]
        out[(i.get("name") or "").lower()] = [u for u in urls if u]
    return out

"""The Test buttons in setup and Settings: each tries what was typed against the real thing."""
import json
import re
import socket
import ssl
import warnings
from datetime import datetime, timezone

import requests
from flask import Blueprint, abort, jsonify, request

from common import APPS, T, env_read, env_write
from jobs import queue_job, running_job

bp = Blueprint("probe", __name__)


def nntp_test(host, port, tls, user, password):
    sock = None
    try:
        sock = socket.create_connection((host, int(port)), timeout=10)
        if tls:
            ctx = ssl.create_default_context()
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            sock = ctx.wrap_socket(sock, server_hostname=host)
        f = sock.makefile("rwb")

        def cmd(line=None):
            if line:
                f.write(line.encode() + b"\r\n")
                f.flush()
            return f.readline().decode("utf-8", "replace").strip()

        greet = cmd()
        if greet[:3] not in ("200", "201"):
            return False, f"the server answered: {greet[:80]}"
        r = cmd(f"AUTHINFO USER {user}")
        if r.startswith("381"):
            r = cmd(f"AUTHINFO PASS {password}")
        cmd("QUIT")
        if r.startswith("281"):
            return True, "logged in"
        if r[:3] in ("481", "482"):
            return False, "username or password is wrong"
        if r.startswith("502"):
            return False, "the server refused the login (connection limit reached, or the account isn't active)"
        return False, f"the server answered: {r[:80]}"
    except (ValueError, OverflowError):
        return False, "The port has to be a number. Usually 563 with SSL, or 119 without."
    except ssl.SSLError:
        return False, "SSL/TLS didn't work on this port. Try 563 with SSL, or 119 without."
    except (socket.timeout, TimeoutError):
        return False, "No answer. Check the server and port."
    except OSError as e:
        return False, f"can't connect: {e.strerror or e}"
    finally:
        if sock:
            sock.close()


def indexer_test(url, key, api_path="/api"):
    base = url.rstrip("/")
    api = base if base.endswith(api_path.rstrip("/")) else base + "/" + api_path.strip("/")
    try:
        r = requests.get(api, params={"t": "caps", "apikey": key}, timeout=15)
    except requests.RequestException:
        return False, "can't reach that URL"
    body = r.text[:4000]
    if "<caps" in body:
        return True, "API key accepted"
    m = re.search(r'<error code="(\d+)" description="([^"]*)"', body)
    if m:
        return False, f"the indexer says: {m.group(2)}"
    return False, f"that doesn't look like a Newznab API (HTTP {r.status_code})"


def iptv_test(kind, url, user, password):
    try:
        if kind == "xtream":
            r = requests.get(url.rstrip("/") + "/player_api.php", params={"username": user, "password": password}, timeout=15)
            info = (r.json() or {}).get("user_info") or {}
            if str(info.get("auth")) != "1":
                return False, "login rejected by the provider", {}
            extra = {"max_connections": info.get("max_connections")}
            exp = info.get("exp_date")
            when = datetime.fromtimestamp(int(exp), timezone.utc).strftime("%Y-%m-%d") if exp and str(exp).isdigit() else "no end date"
            return True, f"Logged in · {info.get('status', 'active')}, until {when}, {info.get('max_connections', '?')} connection(s)", extra
        with requests.get(url, timeout=20, stream=True) as r:      # the first 4 KB is enough; let go of the rest
            head = next(r.iter_content(4096), b"")
        if b"#EXTM3U" in head:
            return True, "playlist found", {}
        return False, f"that URL doesn't return an M3U playlist (HTTP {r.status_code})", {}
    except (requests.RequestException, ValueError):
        return False, "can't reach the provider", {}


def domain_test(domain, dojo=False, reports=False):
    out, ok = [], True
    for sub in ("emby", "request") + (("help",) if reports else ()) + (("dojo",) if dojo else ()):
        host = f"{sub}.{domain}"
        try:
            ips = sorted({a[4][0] for a in socket.getaddrinfo(host, 443)})
            out.append(f"{host} → {', '.join(ips)}")
        except OSError:
            ok = False
            out.append(f"{host} doesn't resolve yet")
    return ok, "; ".join(out)


# Other web apps through Caddy (PROXY_SITES). The host checks the same shapes again before it
# writes them into the Caddyfile (lib/host.sh: caddy_extra_sites).
# Written so each character can only match one way: no slow backtracking on long odd input.
SITE_NAME = re.compile(r"^[a-z0-9]+(?:-+[a-z0-9]+)*(?:\.[a-z0-9]+(?:-+[a-z0-9]+)*)+")
SITE_TARGET = re.compile(r"^(?:https?://)?[A-Za-z0-9]+(?:[.-]+[A-Za-z0-9]+)*:([0-9]{1,5})")


def site_target(raw):
    """"http://192.168.1.50:8080/" → "192.168.1.50:8080"; https:// stays. None when it isn't address:port."""
    t = (raw or "").strip().rstrip("/")
    if t.lower().startswith("http://"):
        t = t[7:]
    elif t.lower().startswith("https://"):
        t = "https://" + t[8:]
    m = SITE_TARGET.fullmatch(t)
    return t if m and 1 <= int(m.group(1)) <= 65535 else None


def site_test(host, target):
    host = re.sub(r"^https?://", "", (host or "").strip().lower()).strip("/")
    t = site_target(target)
    if not SITE_NAME.fullmatch(host):
        return False, "Enter the web address first, e.g. wiki.example.org."
    if not t:
        return False, "Where it runs needs an address and a port, e.g. 192.168.1.50:8080."
    out, ok = [], True
    try:
        ips = sorted({a[4][0] for a in socket.getaddrinfo(host, 443)})
        out.append(f"{host} → {', '.join(ips)}")
    except OSError:
        ok = False
        out.append(f"{host} doesn't resolve yet")
    url = t if t.startswith("https://") else f"http://{t}"
    try:
        with warnings.catch_warnings():   # an app at home with its own certificate is fine here
            warnings.simplefilter("ignore")
            r = requests.get(url, timeout=5, verify=False, allow_redirects=False)
        out.append(f"the app answers (HTTP {r.status_code})")
    except requests.RequestException:
        ok = False
        out.append(f"nothing answers at {t}")
    return ok, "; ".join(out)


@bp.post("/api/dispatcharr/connect")
def api_dispatcharr_connect():
    b = request.get_json(silent=True) or {}
    user, pw = (b.get("username") or "").strip(), b.get("password") or ""
    if not user or not pw:
        return jsonify(ok=False, message="Enter your Dispatcharr username and password.")
    try:
        r = requests.post(APPS["dispatcharr"] + "/api/accounts/token/", json={"username": user, "password": pw}, timeout=T)
        if r.status_code in (400, 401):
            return jsonify(ok=False, message="Dispatcharr didn't accept that login.")
        tok = r.json().get("access")
        h = {"Authorization": f"Bearer {tok}"}
        key = (requests.get(APPS["dispatcharr"] + "/api/accounts/api-keys/", headers=h, timeout=T).json() or {}).get("key")
        if not key:   # only made when the user has none, so a key in use elsewhere keeps working
            key = (requests.post(APPS["dispatcharr"] + "/api/accounts/api-keys/generate/", headers=h, json={}, timeout=T).json() or {}).get("key")
    except (requests.RequestException, ValueError, AttributeError):
        return jsonify(ok=False, message="Dispatcharr isn't answering.")
    if not key:
        return jsonify(ok=False, message="Dispatcharr didn't hand out an API key.")
    if running_job():
        return jsonify(ok=False, message="Another job is still running. Try again when it's done.")
    env_write({"DISPATCHARR_API_KEY": key})
    queue_job("settings")       # the host takes the key over now, no rebuild needed
    return jsonify(ok=True, message="Connected. Watching now shows what's playing through Dispatcharr.")


@bp.post("/api/test/<kind>")
def api_test(kind):
    b = request.get_json(silent=True) or {}
    env = env_read()
    if kind == "usenet":
        pw = b.get("password") or next((p.get("password", "") for p in json.loads(env.get("USENET_PROVIDERS") or "[]")
                                        if p.get("host") == b.get("host")), "")
        ok, msg = nntp_test(b.get("host", ""), b.get("port", 563), bool(b.get("tls", True)), b.get("username", ""), pw)
        return jsonify(ok=ok, message=msg)
    if kind == "indexer":
        key = b.get("apikey") or next((i.get("apikey", "") for i in json.loads(env.get("INDEXERS") or "[]")
                                       if i.get("url") == b.get("url")), "")
        ok, msg = indexer_test(b.get("url", ""), key, b.get("apiPath") or "/api")
        return jsonify(ok=ok, message=msg)
    if kind == "iptv":
        ok, msg, extra = iptv_test(b.get("type", ""), b.get("url", ""), b.get("user", ""),
                                   b.get("password") or env.get("IPTV_PASS", ""))
        return jsonify(ok=ok, message=msg, **extra)
    if kind == "site":
        ok, msg = site_test(b.get("host", ""), b.get("target", ""))
        return jsonify(ok=ok, message=msg)
    if kind == "domain":
        ok, msg = domain_test(b.get("domain", "").strip(), bool(b.get("dojo_https")), bool(b.get("reports")))
        return jsonify(ok=ok, message=msg)
    abort(404)

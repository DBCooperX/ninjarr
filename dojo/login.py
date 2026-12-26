"""Who may use Dojo: the setup code before ninjarr.env is complete, the ninjarr login after that."""
import hmac
import os
import secrets
import socket
import time

from flask import Blueprint, current_app, jsonify, request, session
from flask.sessions import SecureCookieSessionInterface

from common import DOJO_STATE, STATE, env_read, plural, setup_mode

bp = Blueprint("login", __name__)


def secret_key():
    f = DOJO_STATE / "secret-key"
    if not f.exists():
        DOJO_STATE.mkdir(parents=True, exist_ok=True)
        f.write_text(secrets.token_hex(32))
        os.chmod(f, 0o600)
    return f.read_text().strip()


class Sessions(SecureCookieSessionInterface):
    """Opened over HTTPS (dojo.<domain>, through Caddy), the cookie is marked Secure: never sent unencrypted."""
    def get_cookie_secure(self, app):
        return request.headers.get("X-Forwarded-Proto") == "https" and request.remote_addr == caddy_addr()


def protect(app):
    """Puts Dojo behind the login: every address except the page itself asks for one."""
    app.secret_key = secret_key()
    app.session_interface = Sessions()
    app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Strict", PERMANENT_SESSION_LIFETIME=30 * 86400)
    app.register_blueprint(bp)


_failures = {}


def same(a, b):
    """Compares two secrets without giving away how much matched; any characters, umlauts included."""
    return hmac.compare_digest(str(a).encode(), str(b).encode())


def login_mark(env):
    """What a sign-in is tied to: change the login and every sign-in made with the old one ends."""
    login = f"{env.get('ADMIN_USER', '')}\0{env.get('ADMIN_PASSWORD', '')}"
    return hmac.new(current_app.secret_key.encode(), login.encode(), "sha256").hexdigest()


def sign_in(env):
    session.permanent = True
    session["user"] = env["ADMIN_USER"]
    session["login"] = login_mark(env)


def authed():
    env = env_read()
    if setup_mode(env):
        return session.get("setup") is True
    return bool(session.get("user")) and session["user"] == env.get("ADMIN_USER") and same(session.get("login", ""), login_mark(env))


@bp.before_app_request
def guard():
    open_paths = {"/", "/api/session", "/api/login", "/sw.js"}
    # /hook/ is called by Sonarr, Radarr and Seerr, and checks its own token
    if request.path in open_paths or request.path.startswith(("/static/", "/hook/")):
        return None
    # the setup page keeps following its build log after setup is complete (which ends setup mode)
    setup_follow = (session.get("setup") is True and request.method == "GET" and request.path.startswith("/api/jobs")
                    and (STATE / "setup-code").exists())     # gone once the first build went through
    if not authed() and not setup_follow:
        return jsonify(ok=False, message="Please sign in."), 401
    # simple CSRF guard: state-changing calls must come from Dojo's own page
    if request.method != "GET" and request.headers.get("X-Dojo") != "1":
        return jsonify(ok=False, message="Refused."), 403
    return None


def caddy_addr():
    """Caddy's address on the stack's network, the one proxy whose X-Forwarded-For Dojo believes."""
    hit = _caddy_ip.get("v")
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    try:
        ip = socket.gethostbyname("caddy")
    except OSError:
        ip = None
    _caddy_ip["v"] = (time.time(), ip)
    return ip


_caddy_ip = {}
LOCK_AFTER, LOCK_MIN = 5, 15     # wrong logins from one device, then minutes it waits


def login_client():
    ip = request.remote_addr or "?"
    if request.headers.get("X-Forwarded-For") and ip == caddy_addr():
        ip = request.headers["X-Forwarded-For"].split(",")[0].strip()   # through Caddy: the device's own address
    return ip


@bp.post("/api/login")
def api_login():
    ip = login_client()
    now = time.time()
    for k in [k for k, f in _failures.items() if now - f["last"] > 86400]:
        del _failures[k]
    f = _failures.get(ip)
    if f and f["until"] > now:
        left = max(1, round((f["until"] - now) / 60))
        return jsonify(ok=False, message=f"Too many wrong attempts from this device. Try again in {plural(left, 'minute')}."), 429
    # many devices guessing at once: every attempt waits a little, but nobody is locked out
    if sum(x["n"] for x in _failures.values() if now - x["last"] < 3600) >= 50:
        time.sleep(3)
    body = request.get_json(silent=True) or {}
    env = env_read()
    ok = False
    if setup_mode(env):
        code_file = STATE / "setup-code"
        code = code_file.read_text().strip() if code_file.exists() else ""
        ok = bool(code) and same(str(body.get("code", "")).strip(), code)
        if ok:
            session.permanent = True
            session["setup"] = True
    else:
        u, p = str(body.get("user", "")), str(body.get("password", ""))
        ok = same(u, env.get("ADMIN_USER", "\0")) and same(p, env.get("ADMIN_PASSWORD", "\0"))
        if ok:
            sign_in(env)
    if not ok:
        f = _failures.setdefault(ip, {"n": 0, "last": 0, "until": 0})
        f["n"] += 1
        f["last"] = now
        time.sleep(1)
        if f["n"] % LOCK_AFTER == 0:
            f["until"] = now + LOCK_MIN * 60
            return jsonify(ok=False, message=f"That didn't match. Too many wrong attempts from this device: try again in {LOCK_MIN} minutes."), 429
        return jsonify(ok=False, message="That didn't match."), 401
    _failures.pop(ip, None)
    return jsonify(ok=True)


@bp.post("/api/logout")
def api_logout():
    session.clear()
    return jsonify(ok=True)

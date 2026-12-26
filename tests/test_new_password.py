"""lib/apps.sh: a changed login reaches Emby and Dispatcharr, which ask for the present password first."""
import json
import subprocess
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
OLD, NEW = "sample password-1", 'nëw "pass" & word$2'


class Apps(BaseHTTPRequestHandler):
    """Just enough of both: a sign-in, and a password change for whoever is signed in."""
    password, reads_json, changes = OLD, True, 0

    def log_message(self, *a):
        pass

    def answer(self, code, js=None):
        self.send_response(code)
        self.end_headers()
        self.wfile.write(json.dumps(js or {}).encode())

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        cls = type(self)
        is_json = "json" in self.headers.get("Content-Type", "")
        body = json.loads(raw) if is_json and raw else {k: v[0] for k, v in urllib.parse.parse_qs(raw).items()}
        if self.path == "/emby/Users/AuthenticateByName":
            good = body["Pw"] == cls.password
            return self.answer(200 if good else 401, {"AccessToken": "tok", "User": {"Id": "u1"}} if good else None)
        if self.path == "/emby/Users/u1/Password":
            if self.headers.get("X-Emby-Token") != "tok" or (is_json and not cls.reads_json) or body.get("CurrentPw") != cls.password:
                return self.answer(500)
            cls.password, cls.changes = body["NewPw"], cls.changes + 1
            return self.answer(204)
        if self.path == "/api/accounts/token/":
            good = body["password"] == cls.password
            return self.answer(200 if good else 401, {"access": "jwt"} if good else None)
        return self.answer(404)

    def do_PATCH(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        cls = type(self)
        if self.path != "/api/accounts/users/me/" or self.headers.get("Authorization") != "Bearer jwt":
            return self.answer(403)
        cls.password, cls.changes = body["password"], cls.changes + 1
        return self.answer(200)


@pytest.fixture
def apps():
    kind = type("OneTest", (Apps,), {})
    srv = HTTPServer(("127.0.0.1", 0), kind)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    kind.port = srv.server_port
    yield kind
    srv.shutdown()


def run(tmp_path, apps, script, remembered=OLD):
    state = tmp_path / ".state"
    state.mkdir(exist_ok=True)
    if remembered is not None:
        (state / "login").write_text(remembered)
    return subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="$1"; LOG="$1/log"; ANIMATE=0
. "{ROOT}/lib/core.sh"; . "{ROOT}/lib/apps.sh"
ok() {{ echo "ok $*"; }}; warn() {{ echo "warn $*"; }}; info() {{ echo "info $*"; }}
ADMIN_USER=admin ADMIN_PASSWORD="$2" EMBY=http://127.0.0.1:{apps.port}/emby DISPATCHARR=http://127.0.0.1:{apps.port}/api
{script}""", "-", str(tmp_path), NEW], capture_output=True, text=True, check=True).stdout


@pytest.mark.parametrize("reads_json", [True, False])
def test_emby_takes_the_new_password(tmp_path, apps, reads_json):
    apps.reads_json = reads_json
    assert run(tmp_path, apps, "tok=$(emby_new_password) || tok=none; echo $tok") == "tok\n"
    assert (apps.password, apps.changes) == (NEW, 1)


def test_nothing_is_tried_when_the_login_did_not_change(tmp_path, apps):
    assert run(tmp_path, apps, "emby_new_password || echo no", remembered=NEW) == "no\n"
    assert run(tmp_path, apps, "emby_new_password || echo no", remembered="") == "no\n"
    assert apps.password == OLD


def test_dispatcharr_takes_the_new_password(tmp_path, apps):
    assert run(tmp_path, apps, 'dispatcharr_new_password; echo "$dtok"') == "ok Dispatcharr: new password for admin\njwt\n"
    assert apps.password == NEW


def test_the_old_password_is_kept_until_every_app_took_the_new_one(tmp_path, apps):
    state = tmp_path / ".state"
    run(tmp_path, apps, "login_behind Emby; login_settle")
    assert (state / "login").read_text() == OLD
    assert (state / "login-behind").read_text() == "Emby\n"
    run(tmp_path, apps, "login_settle", remembered=None)
    assert (state / "login").read_text() == NEW and (state / "login").stat().st_mode & 0o777 == 0o600
    assert not (state / "login-behind").exists()
    # an app that never had ninjarr's login isn't "behind"
    run(tmp_path, apps, "login_behind Emby; login_settle", remembered=None)
    assert not (state / "login-behind").exists()

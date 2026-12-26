"""An indexer or login that's gone from Settings goes from the app too, when ninjarr had put it there."""
import json
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qsl

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = {"implementation": "Newznab", "name": "Generic Newznab", "appProfileId": 0,
          "fields": [{"name": "baseUrl", "value": ""}, {"name": "apiPath", "value": ""}, {"name": "apiKey", "value": ""}]}


def indexer(i, name, url):
    return {"id": i, "name": name, "appProfileId": 1, "fields": [{"name": "baseUrl", "value": url}, {"name": "apiKey", "value": "k"}]}


class Apps(BaseHTTPRequestHandler):
    """Prowlarr's indexers and Bazarr's settings, as far as ninjarr uses them."""

    def log_message(self, *a):
        pass

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()

    def answer(self, js):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(js).encode())

    def do_GET(self):
        if self.path == "/indexer/schema":
            return self.answer([SCHEMA])
        if self.path == "/indexer":
            return self.answer(self.server.indexers)
        return self.answer({"general": {"enabled_providers": self.server.providers}})

    def do_POST(self):
        body = self.body()
        if self.path.startswith("/indexer"):
            self.server.indexers.append({**json.loads(body), "id": 100 + len(self.server.indexers)})
        elif self.path == "/api/system/settings":
            form = parse_qsl(body, keep_blank_values=True)
            self.server.providers = [v for k, v in form if k == "settings-general-enabled_providers"]
            self.server.login = dict(form).get("settings-opensubtitlescom-username")
        return self.answer({})

    def do_PUT(self):
        i = int(re.search(r"/indexer/(\d+)", self.path)[1])
        self.server.indexers = [json.loads(self.body()) if x["id"] == i else x for x in self.server.indexers]
        return self.answer({})

    def do_DELETE(self):
        i = int(self.path.rsplit("/", 1)[1])
        self.server.indexers = [x for x in self.server.indexers if x["id"] != i]
        return self.answer({})


@pytest.fixture
def srv():
    s = HTTPServer(("127.0.0.1", 0), Apps)
    s.indexers, s.providers, s.login = [indexer(1, "By hand", "https://hand.example.org")], ["podnapisi", "subf2m"], None
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s
    s.shutdown()


def run(tmp_path, srv, call, **env):
    (tmp_path / ".state").mkdir(exist_ok=True)
    out = subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; LOG="{tmp_path}/log"; ANIMATE=0
. "{ROOT}/lib/core.sh"; . "{ROOT}/lib/arr.sh"; . "{ROOT}/lib/apps.sh"
ok() {{ :; }}; info() {{ :; }}; warn() {{ echo "warn $*"; }}
BASE=http://127.0.0.1:{srv.server_port}; BAZARR=$BASE; BAZARR_API_KEY=k; API_KEY=k
{call}"""], capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", **env}, check=True)
    return out.stdout


def set_indexers(tmp_path, srv, *pairs):
    run(tmp_path, srv, "prowlarr_indexers", INDEXERS=json.dumps([{"name": n, "url": u, "apikey": "k"} for n, u in pairs]))
    return [(x["id"], x["name"]) for x in srv.indexers]


def test_indexers_follow_settings(tmp_path, srv):
    one, two = ("One", "https://one.example.org"), ("Two", "https://two.example.org")
    assert set_indexers(tmp_path, srv, one, two) == [(1, "By hand"), (101, "One"), (102, "Two")]
    assert set_indexers(tmp_path, srv, ("Uno", one[1]), two) == [(1, "By hand"), (101, "Uno"), (102, "Two")]      # renamed, not added again
    assert set_indexers(tmp_path, srv, two) == [(1, "By hand"), (102, "Two")]
    assert set_indexers(tmp_path, srv) == [(1, "By hand")]
    assert set_indexers(tmp_path, srv) == [(1, "By hand")]


def test_opensubtitles_goes_with_its_login(tmp_path, srv):
    login = {"OPENSUBTITLES_USER": "me", "OPENSUBTITLES_PASS": "pw"}
    run(tmp_path, srv, "bazarr_providers", **login)
    assert srv.login == "me" and set(srv.providers) == {"podnapisi", "gestdown", "subf2m", "opensubtitlescom"}
    run(tmp_path, srv, "bazarr_providers")
    assert srv.login == "" and set(srv.providers) == {"podnapisi", "gestdown", "subf2m"}
    # turned on in Bazarr by hand: not ninjarr's to turn off
    srv.providers.append("opensubtitlescom")
    run(tmp_path, srv, "bazarr_providers")
    assert "opensubtitlescom" in srv.providers and srv.login is None

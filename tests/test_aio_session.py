"""AIOStreams allows one address 5 sign-ins in 5 minutes, and Dojo, doctor and the version bot all sign
in from the Dojo container. They share one sign-in, so a busy check run never gets turned away."""
import re
from pathlib import Path

import aiostreams
import common

ROOT = Path(__file__).resolve().parent.parent


class Resp:
    def __init__(self, status, data=None):
        self.status_code, self.ok, self._data = status, 200 <= status < 300, data

    def json(self):
        return {"data": self._data}


class FakeAio:
    """AIOStreams with one valid session token; counts sign-ins."""
    def __init__(self):
        self.logins, self.token = 0, None

    def session(self):
        fake = self

        class S:
            def __init__(self):
                import requests
                self.cookies = requests.cookies.RequestsCookieJar()

            def post(self, url, **kw):
                fake.logins += 1
                fake.token = f"t{fake.logins}"
                self.cookies.set("aiostreams.session", fake.token)
                return Resp(200)

            def get(self, url, **kw):
                ok = fake.token and self.cookies.get("aiostreams.session") == fake.token
                return Resp(200, {"ok": True}) if ok else Resp(401)
        return S


def setup(monkeypatch, tmp_path):
    fake = FakeAio()
    monkeypatch.setattr(aiostreams.requests, "Session", fake.session())
    monkeypatch.setattr(aiostreams, "SESSION_FILE", tmp_path / "session")
    monkeypatch.setattr(aiostreams, "no_answer", lambda name: None)
    aiostreams._aio["s"] = None
    return fake


def new_process():
    aiostreams._aio["s"] = None          # what a fresh `app.py checks` starts with


def test_many_check_runs_sign_in_once(monkeypatch, tmp_path):
    fake = setup(monkeypatch, tmp_path)
    for _ in range(8):
        new_process()
        assert aiostreams.aio_get("/engine/status", {}) == {"ok": True}
    assert fake.logins == 1
    assert (tmp_path / "session").stat().st_mode & 0o077 == 0


def test_a_turned_down_sign_in_is_replaced(monkeypatch, tmp_path):
    fake = setup(monkeypatch, tmp_path)
    aiostreams.aio_get("/engine/status", {})
    fake.token = "after-restart"           # AIOStreams restarted: the saved sign-in is no good
    new_process()
    assert aiostreams.aio_get("/engine/status", {}) == {"ok": True}
    assert fake.logins == 2
    assert (tmp_path / "session").read_text() == fake.token


def test_outage_check_only_uses_helpers_that_exist():
    script = (ROOT / "ci" / "outage-check.sh").read_text()
    used = set(re.findall(r"\bA\.([a-z_]+)", script))
    assert used and all(hasattr(common, name) for name in used), used - set(dir(common))
    assert "import app as D, common as A" in script

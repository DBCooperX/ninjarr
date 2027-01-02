"""Dojo's login: any password setup accepts gets in, and a changed one ends every older sign-in."""
import pytest

import app
import common
import settings
from login import _failures


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    common.STATE.mkdir(exist_ok=True)
    monkeypatch.setattr("time.sleep", lambda s: None)      # a wrong login waits a second


def env(pw):
    common.ENV_FILE.write_text(f"ADMIN_USER='admin'\nADMIN_PASSWORD='{pw}'\nUSENET_PROVIDERS='[{{}}]'\n")


def login(c, pw, user="admin"):
    return c.post("/api/login", json={"user": user, "password": pw}).status_code


@pytest.mark.parametrize("pw", ["sample-password-1", "schöner-password-12", "пароль-пароль", "p&<>\"$(x)`\\ 日本"])
def test_any_password_gets_in(pw):
    env(pw)
    _failures.clear()
    c = app.app.test_client()
    assert login(c, "wröng-password") == 401 and login(c, pw, "ädmin") == 401
    assert c.get("/api/jobs").status_code == 401
    assert login(c, pw) == 200
    assert c.get("/api/jobs").status_code == 200


def test_a_new_password_ends_older_sign_ins():
    env("sample-password-1")
    _failures.clear()
    phone = app.app.test_client()
    assert login(phone, "sample-password-1") == 200
    env("sample-password-2")
    assert phone.get("/api/jobs").status_code == 401 and not phone.get("/api/session").json["authed"]
    assert login(phone, "sample-password-1") == 401 and login(phone, "sample-password-2") == 200
    assert phone.get("/api/jobs").status_code == 200


def test_changing_the_password_in_dojo():
    env("sample-password-1")
    _failures.clear()
    here, phone = app.app.test_client(), app.app.test_client()
    assert login(here, "sample-password-1") == 200 and login(phone, "sample-password-1") == 200
    change = lambda cur, new: here.post("/api/password", json={"current": cur, "new": new}, headers={"X-Dojo": "1"})
    assert change("wrong", "sample-password-2").status_code == 400
    for bad in ("short", "has,a,comma,in-it", "has'an'apostrophe", " space at the start", "sample-password-1"):
        assert change("sample-password-1", bad).status_code == 400
    assert not common.PENDING.exists()
    r = change("sample-password-1", "neues-pässwort-2")
    assert r.status_code == 200 and r.json["ok"]
    assert common.PENDING.read_text() == "ADMIN_PASSWORD='neues-pässwort-2'\n"
    assert [p.read_text() for p in (common.JOBS / "queue").iterdir() if not p.name.startswith(".")] == ["apply\n"]
    # this device stays signed in, the other one signs in again
    assert here.get("/api/jobs").status_code == 200 and phone.get("/api/jobs").status_code == 401
    assert change("neues-pässwort-2", "sample-password-3").status_code == 409      # the apps are still being set up


def test_saving_does_only_what_the_change_needs():
    base = {"ADMIN_USER": "admin", "ADMIN_PASSWORD": "sample-password-1", "USENET_PROVIDERS": '[{"host": "a"}]', "INDEXERS": "[]",
            "REPORTS": "no", "PREFERRED_LANGUAGE": "German", "DOMAIN": "", "BACKUP_KEEP": "7"}
    job = lambda **new: settings.job_for({**base, "AUTO_REPLACE": "yes", "DISCORD_WEBHOOK": "", **new}, base)
    assert job() == "settings"                                       # nothing changed; one the file doesn't have is at its default
    assert job(USENET_PROVIDERS='[{"host":"a"}]') == "settings"      # the same, written differently
    assert job(BACKUP_KEEP="14", AUTO_REPLACE="no") == "settings"
    assert job(INDEXERS='[{"name":"One"}]', BACKUP_KEEP="14") == "wire"
    assert job(PREFERRED_LANGUAGE="English") == "wire"
    assert job(PREFERRED_LANGUAGE="English", REPORTS="yes") == "apply"
    assert job(DOMAIN="example.org", DISCORD_WEBHOOK="x") == "apply"
    assert settings.job_for({"BACKUP_KEEP": "14"}, {**base, "USENET_PROVIDERS": "[]"}) == "apply"      # first setup
    # after one that stopped half way, everything
    d = common.JOBS / "20261226-120000-abcdef"
    d.mkdir(parents=True)
    (d / "cmd").write_text("apply\n")
    (d / "status").write_text("failed\n")
    assert job(BACKUP_KEEP="14") == "apply"
    (d / "status").write_text("ok\n")
    assert job(BACKUP_KEEP="14") == "settings"

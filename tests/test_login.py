"""Dojo's login: any password setup accepts gets in, and a changed one ends every older sign-in."""
import sys

import pytest

import common


@pytest.fixture(scope="module")
def dojo(tmp_path_factory):
    root = tmp_path_factory.mktemp("ninjarr")
    (root / ".state").mkdir()
    old = {k: getattr(common, k) for k in ("ROOT", "ENV_FILE", "STATE", "JOBS", "DOJO_STATE", "PENDING", "QUALITY_DISMISSED", "DATA")}
    common.ROOT, common.ENV_FILE, common.STATE = root, root / "ninjarr.env", root / ".state"
    common.JOBS, common.DOJO_STATE = root / ".state/jobs", root / ".state/dojo"
    common.PENDING, common.DATA = common.DOJO_STATE / "ninjarr.env", root / "data"
    sys.modules.pop("app", None)
    import app
    app.time.sleep, sleep = (lambda s: None), app.time.sleep      # a wrong login waits a second
    yield app
    app.time.sleep = sleep
    sys.modules.pop("app", None)
    for k, v in old.items():
        setattr(common, k, v)


def env(pw):
    common.ENV_FILE.write_text(f"ADMIN_USER='admin'\nADMIN_PASSWORD='{pw}'\nUSENET_PROVIDERS='[{{}}]'\n")


def login(c, pw, user="admin"):
    return c.post("/api/login", json={"user": user, "password": pw}).status_code


@pytest.mark.parametrize("pw", ["sample-password-1", "schöner-password-12", "пароль-пароль", "p&<>\"$(x)`\\ 日本"])
def test_any_password_gets_in(dojo, pw):
    env(pw)
    dojo._failures.clear()
    c = dojo.app.test_client()
    assert login(c, "wröng-password") == 401 and login(c, pw, "ädmin") == 401
    assert c.get("/api/jobs").status_code == 401
    assert login(c, pw) == 200
    assert c.get("/api/jobs").status_code == 200


def test_a_new_password_ends_older_sign_ins(dojo):
    env("sample-password-1")
    dojo._failures.clear()
    phone = dojo.app.test_client()
    assert login(phone, "sample-password-1") == 200
    env("sample-password-2")
    assert phone.get("/api/jobs").status_code == 401 and not phone.get("/api/session").json["authed"]
    assert login(phone, "sample-password-1") == 401 and login(phone, "sample-password-2") == 200
    assert phone.get("/api/jobs").status_code == 200

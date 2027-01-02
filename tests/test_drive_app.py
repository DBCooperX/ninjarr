"""Your own Google app for the copies on Drive: typed into Dojo, checked on the host, used to sign in."""
import base64
import json
import os
import subprocess
from pathlib import Path

import pytest

import app
import common

ROOT = Path(__file__).resolve().parent.parent
ID, SECRET = "123456789012-abcdefghij0123456789klmnopqrst.apps.googleusercontent.com", "GOCSPX-AbCdEfGhIjKlMnOp_qr-1"


def sh(tmp_path, body, env=""):
    (tmp_path / ".state/dojo").mkdir(parents=True, exist_ok=True)
    (tmp_path / "ninjarr.env").write_text(env)
    return subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; LOG="{tmp_path}/log"; NINJARR_DATA="{tmp_path}/data"; ENV_FILE="{tmp_path}/ninjarr.env"; NINJARR_VERSION=1
. "{ROOT}/lib/core.sh"; . "{ROOT}/lib/drive.sh"
die() {{ echo "die $*"; exit 1; }}; ok() {{ :; }}; info() {{ :; }}; step() {{ :; }}
env_load
{body}"""], capture_output=True, text=True, env={**os.environ})


def test_the_app_from_dojo_goes_into_ninjarr_env_and_to_rclone(tmp_path):
    (tmp_path / ".state/dojo").mkdir(parents=True)
    (tmp_path / ".state/dojo/drive-app").write_text(f"{ID}\n{SECRET}\n")
    # everything in drive_connect up to rclone's sign-in
    start = 'cp "$ROOT/.state/drive/app.env" "$ROOT/app.seen"; echo "http://127.0.0.1:53682/auth?state=abc" >"$ROOT/.state/drive/authorize.out"'
    r = sh(tmp_path, f"need_tool() {{ :; }}; systemd-run() {{ {start}; }}; setsid() {{ {start}; }}; drive_connect", "DRIVE_BACKUP='yes'\n")
    env = (tmp_path / "ninjarr.env").read_text()
    assert f"DRIVE_CLIENT_ID='{ID}'" in env and f"DRIVE_CLIENT_SECRET='{SECRET}'" in env
    assert not (tmp_path / ".state/dojo/drive-app").exists()
    assert (tmp_path / "app.seen").read_text() == f"RCLONE_DRIVE_CLIENT_ID='{ID}'\nRCLONE_DRIVE_CLIENT_SECRET='{SECRET}'\n"
    assert "die rclone's sign-in didn't point to Google" in r.stdout        # no Google here: it stops there


def test_an_empty_secret_for_the_same_id_keeps_it(tmp_path):
    (tmp_path / ".state/dojo").mkdir(parents=True)
    (tmp_path / ".state/dojo/drive-app").write_text(f"{ID}\n\n")
    sh(tmp_path, "need_tool() { :; }; drive_connect || true", f"DRIVE_CLIENT_ID='{ID}'\nDRIVE_CLIENT_SECRET='{SECRET}'\n")
    assert f"DRIVE_CLIENT_SECRET='{SECRET}'" in (tmp_path / "ninjarr.env").read_text()


@pytest.mark.parametrize("cid, secret", [("nonsense", SECRET), (ID, ""), (ID, "a b c d e f g h")])
def test_a_wrong_app_is_refused(tmp_path, cid, secret):
    r = sh(tmp_path, f"drive_app_set '{cid}' '{secret}'")
    assert r.returncode == 1 and r.stdout.startswith("die that's not a Client")


def test_the_sign_in_keeps_the_app(tmp_path):
    token = json.dumps({"access_token": "a", "refresh_token": "r", "token_type": "Bearer", "expiry": "2030-01-01T00:00:00Z"})
    r = sh(tmp_path, f"""need_tool() {{ :; }}; drive_rclone() {{ cp "$(drive_conf)" "$ROOT/conf.seen"; return 1; }}
drive_setup '{token}' """, f"DRIVE_CLIENT_ID='{ID}'\nDRIVE_CLIENT_SECRET='{SECRET}'\n")
    assert (tmp_path / "conf.seen").exists(), r.stdout + r.stderr
    conf = (tmp_path / "conf.seen").read_text()
    assert f"client_id = {ID}\nclient_secret = {SECRET}\n" in conf and "scope = drive.file\n" in conf, r.stdout


def test_the_blob_for_another_pc_carries_the_app(tmp_path):
    out = sh(tmp_path, "drive_blob", f"DRIVE_CLIENT_ID='{ID}'\nDRIVE_CLIENT_SECRET='{SECRET}'\n").stdout
    assert "=" not in out
    assert json.loads(base64.b64decode(out + "=" * (-len(out) % 4))) == {"scope": "drive.file", "client_id": ID, "client_secret": SECRET}
    assert sh(tmp_path, "drive_blob").stdout == "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ"


@pytest.fixture
def dojo(monkeypatch):
    common.STATE.mkdir(exist_ok=True)
    common.ENV_FILE.write_text(f"ADMIN_USER='admin'\nADMIN_PASSWORD='sample-password-1'\nUSENET_PROVIDERS='[{{}}]'\nDRIVE_CLIENT_ID='{ID}'\n")
    c = app.app.test_client()
    with c.session_transaction() as s:
        s["user"] = "admin"
    monkeypatch.setattr("login.authed", lambda: True, raising=False)
    return c


def post(c, **body):
    return c.post("/api/drive/app", json=body, headers={"X-Dojo": "1"})


def test_dojo_checks_the_app_before_the_host_sees_it(dojo):
    f = common.DOJO_STATE / "drive-app"
    assert post(dojo, client_id="nonsense", client_secret=SECRET).status_code == 400
    assert post(dojo, client_id="123456789012-other0123456789.apps.googleusercontent.com", client_secret="").status_code == 400
    assert post(dojo, client_id=ID, client_secret="").json["ok"] and f.read_text() == f"{ID}\n\n"      # keeps the secret there
    assert post(dojo, client_id="", client_secret="").json["ok"] and f.read_text() == "\n\n"           # rclone's shared app

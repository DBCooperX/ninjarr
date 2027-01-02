"""lib/backup.sh: one backup, restore or restart at a time."""
import os
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def script(tmp_path, body, **env):
    return ["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; LOG="{tmp_path}/log"; NINJARR_DATA="{tmp_path}/data"; ENV_FILE="{tmp_path}/ninjarr.env"; NINJARR_VERSION=1
. "{ROOT}/lib/backup.sh"; . "{ROOT}/lib/osupdates.sh"
ok() {{ echo "ok $*"; }}; info() {{ echo "info $*"; }}; warn() {{ echo "warn $*"; }}; die() {{ echo "die $*"; exit 1; }}
docker() {{ return 1; }}; sqlite3() {{ :; }}; systemd-run() {{ :; }}
{body}"""], {**os.environ, **env}


def test_a_second_backup_and_a_restart_wait_for_the_first(tmp_path):
    (tmp_path / "data/appdata/sonarr").mkdir(parents=True)
    (tmp_path / "data/appdata/sonarr/config.xml").write_text("x")
    (tmp_path / "ninjarr.env").write_text("TZ='Etc/UTC'\n")
    cmd, env = script(tmp_path, "backup_lock; touch $ROOT/held; sleep 2; echo first done >>$ROOT/order")
    first = subprocess.Popen(cmd, env=env)
    while not (tmp_path / "held").exists():
        time.sleep(.02)
    cmd, env = script(tmp_path, "backup; echo second done >>$ROOT/order; reboot_host")
    out = subprocess.run(cmd, env=env, capture_output=True, text=True, check=True).stdout.splitlines()
    first.wait()
    assert (tmp_path / "order").read_text() == "first done\nsecond done\n"
    assert out[0] == "info a backup or restore is running: waiting for it to finish"
    assert out[1].startswith("ok backup ninjarr-") and out[2].startswith("ok restarting")
    assert len(list((tmp_path / "data/backups").glob("ninjarr-*.tar.gz"))) == 1 and not list((tmp_path / "data/backups").glob(".staging*"))


def test_waiting_ends(tmp_path):
    cmd, env = script(tmp_path, "backup_lock; touch $ROOT/held; sleep 3")
    first = subprocess.Popen(cmd, env=env)
    while not (tmp_path / "held").exists():
        time.sleep(.02)
    cmd, env = script(tmp_path, "backup_lock", BACKUP_WAIT="1")
    r = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False)
    first.kill()
    first.wait()
    assert r.returncode == 1 and "die the other backup" in r.stdout

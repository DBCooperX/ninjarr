"""lib/drive.sh: a copy that didn't go up to Google Drive is tried again every hour."""
import json
import os
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLD, NEW = "ninjarr-20270101-043700.tar.gz", "ninjarr-20270102-043754.tar.gz"


def run(tmp_path, body, ok=False, ago=3700, name=NEW + ".gpg", backups=(OLD, NEW)):
    (tmp_path / ".state/drive").mkdir(parents=True, exist_ok=True)
    (tmp_path / ".state/drive/rclone.conf").write_text("[ninjarr-drive]\n")
    (tmp_path / ".state/drive.json").write_text(json.dumps({"ok": ok, "at": int(time.time()) - ago, "name": name}))
    (tmp_path / "data/backups").mkdir(parents=True, exist_ok=True)
    for i, b in enumerate(backups):
        f = tmp_path / "data/backups" / b
        f.write_text("x")
        os.utime(f, (1000 + i, 1000 + i))
    return subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; LOG="{tmp_path}/log"; NINJARR_DATA="{tmp_path}/data"; DRIVE_BACKUP=yes
. "{ROOT}/lib/backup.sh"; . "{ROOT}/lib/drive.sh"
info() {{ echo "info $*"; }}; drive_upload() {{ echo "upload $1"; }}
{body}"""], capture_output=True, text=True, check=True).stdout


def test_a_failed_copy_is_tried_again_after_an_hour(tmp_path):
    assert run(tmp_path, "drive_retry_file") == f"{tmp_path}/data/backups/{NEW}"
    assert run(tmp_path, "drive_retry").splitlines()[-1] == f"upload {tmp_path}/data/backups/{NEW}"


def test_not_before_an_hour_not_when_it_worked_not_for_an_older_backup(tmp_path):
    assert run(tmp_path, "drive_retry_file", ago=600) == ""
    assert run(tmp_path, "drive_retry_file", ok=True) == ""
    assert run(tmp_path, "drive_retry_file", name=OLD + ".gpg") == ""     # a newer backup took its place
    assert run(tmp_path / "gone", "drive_retry_file", backups=(OLD,)) == ""   # deleted here


def test_it_steps_aside_while_a_backup_runs(tmp_path):
    assert run(tmp_path, 'exec 5>"$ROOT/.state/backup.lock"; flock 5; ( drive_retry )') == ""

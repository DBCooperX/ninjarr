"""lib/reports.sh report_full_read: only a read that got to the end says a file is fine, and one that's
stopped or cut off leaves nothing running inside Emby's container."""
import os
import subprocess
import time
from pathlib import Path

import pytest

LIB = Path(__file__).resolve().parent.parent / "lib"

BROKEN = "\n".join(f"[matroska @ 0x1] Element at 0x{i} exceeds containing master element" for i in range(4))
# "docker exec emby sh -c …" runs here instead, with a stand-in for Emby's ffmpeg
DOCKER = '''#!/bin/bash
[ -z "$NO_EMBY" ] || { echo "Error response from daemon: container abc is not running" >&2; exit 1; }
shift 2
args=(); for a in "$@"; do args+=("${a/#\\/app\\/emby\\/lib\\/ld-linux-x86-64.so.2/$READER}"); done
exec "${args[@]}"
'''
READER = '''#!/bin/bash
echo $$ >"$READER.pid"
[ -z "$SAID" ] || printf '%s\\n' "$SAID" >&2
[ -z "$MANY" ] || while :; do echo "[matroska @ 0x1] broken again"; done >&2
sleep "${TAKES:-0}"
exit "${RC:-0}"
'''


def read(tmp_path, stop="", **env):
    for name, text in (("docker", DOCKER), ("reader", READER)):
        (tmp_path / name).write_text(text)
        (tmp_path / name).chmod(0o755)
    script = f'''set -Eeuo pipefail
ROOT=/nonexistent; . "{LIB}/reports.sh"; REPORT_STOP_EVERY=1
REPORT_FULL_READ_SECONDS={env.pop("LIMIT", 60)}
someone() {{ [[ -f "{tmp_path}/playing" ]]; }}
rc=0; report_full_read /library/a.mkv {stop} || rc=$?; echo " $rc"'''
    r = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True, timeout=30,
                       env={"PATH": f"{tmp_path}:/usr/bin:/bin", "READER": str(tmp_path / "reader"), **env})
    return r.stdout.rstrip("\n")


def still_reading(tmp_path):
    pid = int((tmp_path / "reader.pid").read_text())
    for _ in range(20):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        time.sleep(.1)
    return True


@pytest.mark.parametrize("said, rc, want", [
    ("", 0, "ok 0"),
    ("one odd timestamp", 0, "ok 0"),
    (BROKEN, 0, "broken 4 0"),
    (BROKEN, 1, "broken 4 0"),                     # stopped, but with enough to go by
    ("[in#0 @ 0x1] File ended prematurely", 0, "broken 11 0"),
    ("[in#0 @ 0x1] Error opening input: Input/output error\nError opening input file /library/a.mkv.\nError opening input files: Input/output error", 251, " 1"),
    ("", 137, " 1"),                               # killed
])
def test_verdict(tmp_path, said, rc, want):
    assert read(tmp_path, SAID=said, RC=str(rc)) == want


def test_no_emby_is_no_verdict(tmp_path):
    assert read(tmp_path, NO_EMBY="1") == " 1"


def test_a_read_that_takes_too_long_ends_and_gives_no_verdict(tmp_path):
    assert read(tmp_path, TAKES="50", LIMIT=2) == " 1"
    assert not still_reading(tmp_path)


def test_someone_pressing_play_ends_it(tmp_path):
    (tmp_path / "playing").touch()
    assert read(tmp_path, stop="someone", TAKES="50") == " 2"
    assert not still_reading(tmp_path)


def test_endless_errors_end_it(tmp_path):
    assert read(tmp_path, MANY="1") == "broken 500 0"
    assert not still_reading(tmp_path)

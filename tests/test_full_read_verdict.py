"""lib/reports.sh report_full_read: only a read that got to the end says a file is fine."""
import subprocess
from pathlib import Path

import pytest

LIB = Path(__file__).resolve().parent.parent / "lib"

BROKEN = "\n".join(f"[matroska @ 0x1] Element at 0x{i} exceeds containing master element" for i in range(4))


@pytest.mark.parametrize("said, rc, want", [
    ("", 0, "ok"),
    ("one odd timestamp", 0, "ok"),
    (BROKEN, 0, "broken 4"),
    (BROKEN, 1, "broken 4"),                       # stopped, but with enough to go by
    ("[in#0 @ 0x1] File ended prematurely", 0, "broken 11"),
    ("Error response from daemon: container abc is not running", 1, ""),
    ("[in#0 @ 0x1] Error opening input: Input/output error\nError opening input file /library/a.mkv.\nError opening input files: Input/output error", 251, ""),
    ("", 137, ""),                                 # killed
    ("", 124, ""),                                 # took too long
])
def test_verdict(said, rc, want):
    script = f'''set -Eeuo pipefail
ROOT=/nonexistent; . "{LIB}/reports.sh"
timeout() {{ printf '%s\\n' "$SAID"; return {rc}; }}
docker() {{ :; }}
report_full_read /library/a.mkv || true'''
    out = subprocess.run(["bash", "-c", script], capture_output=True, text=True, env={"SAID": said, "PATH": "/usr/bin:/bin"})
    assert (out.stdout, out.returncode) == (want, 0), out.stderr

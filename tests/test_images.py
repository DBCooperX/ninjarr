"""lib/images.sh: which app images housekeeping clears away."""
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "images.sh"
S = "lscr.io/linuxserver/sonarr:"


def old(tmp_path, wanted, local, seen=()):
    (tmp_path / ".state").mkdir(exist_ok=True)
    (tmp_path / ".state/images.tsv").write_text("".join(f"{t}\t{n}\n" for t, n in seen))
    (tmp_path / "wanted").write_text("".join(f"{x}\n" for x in wanted))
    (tmp_path / "local").write_text("".join(f"{x}\n" for x in local))
    return subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; . "{LIB}"; ALL_PROFILES=()
compose() {{ cat "$ROOT/wanted"; }}; docker() {{ cat "$ROOT/local"; }}
images_old"""], capture_output=True, text=True, check=True).stdout.split()


def test_the_version_before_stays(tmp_path):
    local = [S + "4.0.9-ls1", S + "4.0.10-ls2", S + "4.0.11-ls3", S + "4.0.12-ls4", "ninjarr-dojo:local", "someone/else:1", "someone/else:2", S + "<none>"]
    # the one that ran before 4.0.12, not simply the next lower number (it had been tried and gone back from)
    assert old(tmp_path, [S + "4.0.12-ls4", "ninjarr-dojo:local"], local, [(300, S + "4.0.12-ls4"), (200, S + "4.0.10-ls2"), (100, S + "4.0.9-ls1")]) \
        == [S + "4.0.11-ls3", S + "4.0.9-ls1"]
    # nothing noted yet: the newest one below
    assert old(tmp_path, [S + "4.0.12-ls4"], local) == [S + "4.0.10-ls2", S + "4.0.9-ls1"]


def test_an_update_that_is_still_downloading_is_left_alone(tmp_path):
    local = [S + "4.0.11-ls3", S + "4.0.12-ls4"]
    assert old(tmp_path, [S + "4.0.12-ls4"], local, [(300, S + "4.0.11-ls3")]) == []
    assert old(tmp_path, [], local) == []       # compose didn't answer: nothing goes


def test_a_registry_with_a_port_is_no_version(tmp_path):
    r = "registry.example.org:5000/app"
    assert old(tmp_path, [r + ":3"], [r + ":1", r + ":2", r + ":3", "registry.example.org:5000/other:1"]) == [r + ":1"]


def test_the_note_keeps_the_last_time_each_was_running(tmp_path):
    (tmp_path / ".state").mkdir()
    (tmp_path / ".state/images.tsv").write_text(f"100\t{S}1\n50\t{S}0\n")
    subprocess.run(["bash", "-c", f"""set -Eeuo pipefail
ROOT="{tmp_path}"; . "{LIB}"; docker() {{ printf '%s\\n' "{S}1" "{S}2" "{S}2" sha256:abc 0123456789ab; }}; images_note"""], check=True)
    rows = [x.split("\t") for x in (tmp_path / ".state/images.tsv").read_text().splitlines()]
    assert [n for _, n in rows] == [S + "1", S + "2", S + "0"] and int(rows[0][0]) > 100 and rows[2][0] == "50"

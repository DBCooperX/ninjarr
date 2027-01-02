"""lib/libcheck.sh libcheck_sizes: season-pack files AIOStreams lists bigger than they are get their real size."""
import json
import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
pytestmark = pytest.mark.skipif(not shutil.which("sqlite3"), reason="needs the sqlite3 command")

H = "a0ccf2eb243a20d5c796e8bedef56eabffe68523"


def mkv(path, end, length):
    """A file whose MKV header says the video ends at END, LENGTH bytes long."""
    v = end - 17                                   # EBML head (5 bytes), Segment id (4), 8-byte size
    head = bytes.fromhex("1a45dfa380" "18538067") + bytes([1]) + v.to_bytes(7, "big")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(head + b"\x11" * (length - len(head)))


def setup(tmp_path):
    data = tmp_path / "data"
    files = [{"index": 45, "name": "Show.S01E15.mkv", "size": 103300},      # too big: its end is 100000
             {"index": 46, "name": "Show.S01E16.mkv", "size": 103300},      # bytes go on past the header's end
             {"index": 47, "name": "Show.S01E17.mkv", "size": 100000},      # right already
             {"index": 48, "name": "Show.S01E18.mkv", "size": 103300, "path": "inner/Show.S01E18.mkv"}]   # out of an archive
    db = data / "appdata" / "aiostreams" / "db.sqlite"
    db.parent.mkdir(parents=True)
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE usenet_library (nzb_hash TEXT PRIMARY KEY, name TEXT, status TEXT, files TEXT)")
    c.execute("INSERT INTO usenet_library VALUES (?, 'Show.S01', 'available', ?)", (H, json.dumps(files)))
    c.commit()
    c.close()
    for f, length in zip(files, (100000, 103300, 100000, 103300)):
        mkv(data / "stream" / "aiostreams" / "usenet" / "by-id" / H / str(f["index"]) / f["name"], 100000, length)
        link = data / "library" / "tv" / "Show" / f"Show - {f['name']}"
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(f"/mnt/aiostreams/usenet/by-id/{H}/{f['index']}/{f['name']}")
    (tmp_path / ".state").mkdir()
    return data, db


def run(tmp_path, data, db):
    script = f'ROOT="{tmp_path}"; NINJARR_DATA="{data}"; . "{ROOT}/lib/core.sh"; . "{ROOT}/lib/cutcheck.sh"; . "{ROOT}/lib/libcheck.sh"; libcheck_sizes "{db}"'
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True).stdout


def sizes(db):
    c = sqlite3.connect(db)
    files = json.loads(c.execute("SELECT files FROM usenet_library").fetchone()[0])
    c.close()
    return {f["index"]: f["size"] for f in files}


def test_only_the_file_that_really_ends_early_gets_its_real_size(tmp_path):
    data, db = setup(tmp_path)
    assert run(tmp_path, data, db) == "1"
    assert sizes(db) == {45: 100000, 46: 103300, 47: 100000, 48: 103300}
    sized = (tmp_path / ".state" / "libcheck.sized").read_text().split("\t")
    assert sized[1:] == ["Show.S01E15.mkv", "103300", "100000\n"]
    seen = dict(l.split("\t") for l in (tmp_path / ".state" / "libcheck.sizes").read_text().splitlines())
    assert seen == {f"{H}/45": "100000", f"{H}/46": "103300", f"{H}/47": "100000"}


def test_a_file_looked_at_is_not_read_again_until_aiostreams_changes_its_size(tmp_path):
    data, db = setup(tmp_path)
    run(tmp_path, data, db)
    assert run(tmp_path, data, db) == "0"
    # AIOStreams took the release in again, with the old size: it's set right again
    c = sqlite3.connect(db)
    c.execute("UPDATE usenet_library SET files = json_set(files, '$[0].size', 103300)")
    c.commit()
    c.close()
    assert run(tmp_path, data, db) == "1"
    assert sizes(db)[45] == 100000

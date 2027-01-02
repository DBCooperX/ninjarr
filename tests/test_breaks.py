"""lib/cutcheck.sh: a release that breaks at the same spot again and again while it plays."""
import json
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "cutcheck.sh"


def bash(script, stdin=""):
    return subprocess.run(["bash", "-c", f'. "{LIB}"\n{script}'], input=stdin, capture_output=True, text=True, check=True).stdout


def line(t, off, size=8479236218):
    return json.dumps({"level": "warn", "time": t, "module": "engine:usenet",
                       "msg": f"hole fill serves damage as it is from {off}: tracker lost the structure; tracker: element runs "
                              f"past its parent at {off - 1000} (id 1101d986) under [18538067..Some({size})]: 50 | 11"})


def test_breaks_are_read_from_aiostreams_log(tmp_path):
    log = tmp_path / "aio.log"
    log.write_text("\n".join([line("2026-12-12T09:06:21.373Z", 200343552), "not json", '{"msg": "something else"}']) + "\n")
    (tmp_path / "docker").write_text(f'#!/bin/sh\ncat "{log}"\n')
    (tmp_path / "docker").chmod(0o755)
    got = subprocess.run(["bash", "-c", f'PATH="{tmp_path}:$PATH"; . "{LIB}"; cut_log_breaks 0'],
                         capture_output=True, text=True, check=True).stdout
    assert got == "1797066381\t8479236218\t200343552\n"


def test_three_times_in_ten_minutes_counts_but_not_spread_out_or_at_the_end():
    rows = [(100, 8479236218, 200343552), (110, 8479236218, 200343552), (125, 8479236218, 200343552),   # 3 in 25 s
            (100, 8479236218, 8479105024), (110, 8479236218, 8479105024), (120, 8479236218, 8479105024),  # the last MB
            (0, 99999999, 5000), (900, 99999999, 5000), (1800, 99999999, 5000)]                          # 15 min apart
    got = bash("cut_repeated_breaks", "".join(f"{t}\t{s}\t{o}\n" for t, s, o in rows))
    assert got == "8479236218 200343552\n"

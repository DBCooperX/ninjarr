import json

import health


def test_library_check_turns_ms_into_seconds_and_keeps_only_known_repairs(tmp_path, monkeypatch):
    monkeypatch.setattr(health, "STATE", tmp_path)
    (tmp_path / "libcheck.json").write_text(json.dumps({
        "at": 1_800_000_000_000, "since": 1_799_000_000_000, "asked": 0, "window": "02:00-08:00",
        "releases": 10, "parked": 2, "checked": 4, "swept": 0, "due": 6, "last_night": 3, "degraded": 1, "last_check": 0,
        "repairs": [{"name": "Sample.Show.S01E01", "state": "searched", "reason": "degraded", "at": 1_799_500_000_000},
                    {"name": "Sample.Film", "state": "done", "reason": "failed", "at": None, "error": None},
                    {"name": "x", "state": "something new"}, "junk"]}))
    d = health.library_check()
    assert (d["at"], d["since"], d["asked"], d["last_check"]) == (1_800_000_000, 1_799_000_000, None, None)
    assert (d["releases"], d["checked"], d["due"], d["parked"]) == (10, 4, 6, 2)
    assert [(r["name"], r["state"], r["reason"], r["at"], r["error"]) for r in d["repairs"]] == [
        ("Sample.Show.S01E01", "searched", "degraded", 1_799_500_000, ""), ("Sample.Film", "done", "failed", None, "")]


def test_library_check_is_none_until_the_host_wrote_it(tmp_path, monkeypatch):
    monkeypatch.setattr(health, "STATE", tmp_path)
    assert health.library_check() is None
    (tmp_path / "libcheck.json").write_text("{not json")
    assert health.library_check() is None


def test_housekeeping(tmp_path):
    import sysstats
    assert sysstats.housekeeping(str(tmp_path)) is None
    (tmp_path / "housekeeping.json").write_text('{"at": 1765350000, "freed_mb": 26388}')
    assert sysstats.housekeeping(str(tmp_path)) == {"at": 1765350000, "freed_mb": 26388}
    (tmp_path / "housekeeping.json").write_text("{bad")
    assert sysstats.housekeeping(str(tmp_path)) is None


def test_cutcheck_entries_says_what_found_it(tmp_path, monkeypatch):
    import time
    import health
    monkeypatch.setattr(health, "STATE", tmp_path)
    now = int(time.time())
    (tmp_path / "cutcheck.tsv").write_text(
        f"{now}\tsonarr\treplaced\tShow.S01.1080p-GRP\tShow - S01E01.mkv\treport\n"
        f"{now}\tsonarr\tmanual\tShow.S02.2160p-GRP\tShow - S02E01.mkv\tplayback\n")
    got = {e["file"]: e["by"] for e in health.cutcheck_entries()}
    assert got == {"Show - S01E01.mkv": "report", "Show - S02E01.mkv": "playback"}

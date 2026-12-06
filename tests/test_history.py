import time

import pytest

import history


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(history, "DB", tmp_path / "history.db")
    monkeypatch.setattr(history, "_ready", [])
    c = history.connect()
    yield c
    c.close()


@pytest.mark.parametrize("text,kind,grp", [
    ("Some Show - S5, Ep7 - Name", "episode", "Some Show"),
    ("CH: Sport 2 HD 1232", "channel", "CH: Sport 2 HD"),
    ("US: Hockey Replay 1 HD 112", "channel", "US: Hockey Replay 1 HD"),
    ("News 24 - Evening news 2026_10_20_17_00_00", "channel", "News 24"),
    ("Apollo 13", None, None),                     # a film: no IPTV-style name
    ("Mission: Impossible 2", None, None),         # one digit: a sequel, not a channel number
    ("Some Film: Part 2049", None, None),          # a year-like number
    ("A Documentary About Something", None, None),
])
def test_reads_emby_log_text(text, kind, grp):
    d = history.describe_text(text)
    assert (d and d["kind"], d and d["grp"]) == (kind, grp)


def test_a_known_channel_is_recognised_even_without_iptv_style():
    assert history.describe_text("Local TV 5", {"local tv"})["kind"] == "channel"


def add(db, **p):
    base = {"id": str(len(db.execute("SELECT id FROM plays").fetchall())), "user": "guest", "watched": 3600,
            "started": time.time() - 3600, "last": time.time(), "via": "usenet", "kind": "episode"}
    base.update(p)
    db.execute(f"INSERT INTO plays ({', '.join(base)}) VALUES ({', '.join('?' * len(base))})", list(base.values()))
    db.commit()


def test_tidy_moves_log_channels_to_live_tv(db):
    add(db, kind="other", via="usenet", grp="CH: Sport 2 HD 1232", title="CH: Sport 2 HD 1232", origin="emby-log")
    add(db, kind="other", via="usenet", grp="Apollo 13", title="Apollo 13", origin="emby-log")
    history.tidy_log_plays(db)
    got = {r["title"]: (r["kind"], r["via"]) for r in db.execute("SELECT title, kind, via FROM plays")}
    assert got == {"CH: Sport 2 HD": ("channel", "livetv"), "Apollo 13": ("other", "usenet")}


def test_converted_for_bitrate_split_into_home_and_away(db):
    cap = "the bitrate is above the device's or connection's limit"
    add(db, method="transcoding", reasons=cap, ip="8.8.4.4", device="Living room TV", client="Emby for Samsung")
    add(db, method="transcoding", reasons=cap, ip="192.168.1.20", device="Tablet", client="Emby for iOS", watched=1800)
    add(db, method="direct play", ip="192.168.1.21", device="Stick", client="AndroidTv", watched=5400)
    add(db, method="transcoding", reasons=cap, via="livetv", kind="channel", ip="8.8.4.4")    # live TV: not counted
    c = history.capped(time.time() - 86400)
    assert (c["capped_h"], c["away_h"], c["pct"]) == (1.5, 1.0, 50)
    assert [(p["device"], p["away"]) for p in c["players"]] == [("Living room TV", True), ("Tablet", False)]


def test_recorder_counts_watching_and_drops_zapping(db):
    rec = history.Recorder(sample=lambda: [])
    t = 1_000_000.0
    play = {"key": "a", "user": "guest", "title": "Film", "grp": "Film", "kind": "movie", "via": "usenet"}
    zap = {"key": "b", "user": "guest", "title": "Other", "grp": "Other", "kind": "movie", "via": "usenet"}
    for i in range(30):
        rec.step(db, [play] + ([zap] if i < 2 else []), now=t + i * 5)
    rec.step(db, [], now=t + 400)
    rows = {r["title"]: r["watched"] for r in db.execute("SELECT title, watched FROM plays")}
    assert rows == {"Film": 145.0}

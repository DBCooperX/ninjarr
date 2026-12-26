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


def test_log_channels_are_live_tv_films_are_not():
    d = history.describe_text("CH: Sport 2 HD 1232")
    assert (d["kind"], d["via"], d["title"]) == ("channel", "livetv", "CH: Sport 2 HD")
    assert history.describe_text("Apollo 13") is None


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


def play(**kw):
    return {"key": "s1-7", "user": "guest", "device": "Living room TV", "client": "Emby for Samsung", "item_id": "7", "title": "Low Tide S01E01",
            "via": "usenet", "kind": "episode", "grp": "Low Tide", "position": 0, "paused": False, **kw}


def plays(db):
    return [(round(r["watched"]), round(r["last"] - r["started"])) for r in db.execute("SELECT * FROM plays ORDER BY started")]


def test_a_play_goes_on_after_dojo_restarted(db):
    t = 1_800_000_000
    before = history.Recorder(None)
    for i in range(0, 125, 5):
        before.step(db, [play(position=i)], t + i)
    # an update takes three minutes, the film runs on; the session's own key can be another one
    after = history.Recorder(None)
    after.step(db, [play(key="s2-7", position=300)], t + 300)
    after.step(db, [play(key="s2-7", position=305)], t + 305)
    assert plays(db) == [(305, 305)]


def test_what_is_another_play_after_a_restart(db):
    t = 1_800_000_000
    history.Recorder(None).step(db, [play(), play(key="b", device="Phone")], t)
    after = history.Recorder(None)
    after.step(db, [play(position=0, item_id="8", title="Low Tide S01E02"), play(key="b", device="Phone", user="mara")], t + 60)
    assert len(plays(db)) == 4
    # long after, the same episode again is a second play
    history.Recorder(None).step(db, [play()], t + 3600)
    assert db.execute("SELECT COUNT(*) FROM plays WHERE started = ?", (t + 3600,)).fetchone()[0] == 1
    # stopped and started again while Dojo ran: two plays, as before
    r = history.Recorder(None)
    r.step(db, [play(user="jon")], t + 5000)
    r.step(db, [play(user="jon")], t + 5025)
    r.step(db, [], t + 5200)
    r.step(db, [play(user="jon")], t + 5210)
    assert db.execute("SELECT COUNT(*) FROM plays WHERE user = 'jon'").fetchone()[0] == 2

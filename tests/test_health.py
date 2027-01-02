import health


def capped(pct=62, h=37.4, away=37.4):
    return {"hours": 60.1, "capped_h": h, "away_h": away, "pct": pct,
            "players": [{"device": "Living room TV", "app": "Samsung", "hours": 20, "away": True},
                        {"device": "Tablet", "app": "iOS", "hours": 9, "away": True},
                        {"device": "Stick", "app": "AndroidTv", "hours": 5, "away": True},
                        {"device": "Phone", "app": "Android", "hours": 2, "away": True}]}


def emby(monkeypatch, server_limit=0, user_limits=(0, 0)):
    answers = {"/emby/System/Configuration": {"RemoteClientBitrateLimit": server_limit},
               "/emby/Users": [{"Policy": {"RemoteClientBitrateLimit": x}} for x in user_limits]}
    monkeypatch.setattr(health, "get_json", lambda app, path, env, default=None: answers.get(path, default))


def test_players_capping_quality_are_a_note_not_a_warning(monkeypatch):
    emby(monkeypatch)
    monkeypatch.setattr(health, "quality_dismissed", lambda: set())
    monkeypatch.setattr(health.history, "capped", lambda since: capped())
    [row] = health.quality_cap_check({})
    assert row["status"] == "note" and row["label"] == "Quality setting in the players"
    assert "Living room TV, Tablet, Stick and 1 more" in row["detail"] and "away from home" in row["detail"]


def test_dismissed_players_are_left_out(monkeypatch):
    emby(monkeypatch)
    monkeypatch.setattr(health.history, "capped", lambda since: capped())
    monkeypatch.setattr(health, "quality_dismissed", lambda: {"Living room TV|Samsung"})
    [row] = health.quality_cap_check({})
    assert "Living room TV" not in row["detail"] and "Tablet, Stick, Phone" in row["detail"] and "(16 h)" in row["detail"]
    monkeypatch.setattr(health, "quality_dismissed", lambda: {"Living room TV|Samsung", "Tablet|iOS", "Stick|AndroidTv"})
    assert health.quality_cap_check({}) == []     # 2 h left: too little to mention


def test_dismiss_is_remembered(monkeypatch, tmp_path):
    import common
    monkeypatch.setattr(common, "DOJO_STATE", tmp_path)
    monkeypatch.setattr(common, "QUALITY_DISMISSED", tmp_path / "q.json")
    common.set_quality_dismissed("TV|Samsung", True)
    common.set_quality_dismissed("Pad|iOS", True)
    common.set_quality_dismissed("Pad|iOS", False)
    assert common.quality_dismissed() == {"TV|Samsung"}


def test_emby_limit_is_named_when_set(monkeypatch):
    emby(monkeypatch, user_limits=(0, 8000000))
    monkeypatch.setattr(health.history, "capped", lambda since: capped())
    [row] = health.quality_cap_check({})
    assert row["label"] == "Quality limit away from home"


def test_nothing_when_it_hardly_happens(monkeypatch):
    emby(monkeypatch)
    monkeypatch.setattr(health, "quality_dismissed", lambda: set())
    monkeypatch.setattr(health.history, "capped", lambda since: capped(pct=5, h=0.5, away=0))
    assert health.quality_cap_check({}) == []

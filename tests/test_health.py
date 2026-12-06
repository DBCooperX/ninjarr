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


def test_players_capping_quality_are_named(monkeypatch):
    emby(monkeypatch)
    monkeypatch.setattr(health.history, "capped", lambda since: capped())
    [row] = health.quality_cap_check({})
    assert row["status"] == "warn" and row["label"] == "Quality limit in the players"
    assert "Living room TV, Tablet, Stick and 1 more" in row["detail"] and "away from home" in row["detail"]


def test_emby_limit_is_named_when_set(monkeypatch):
    emby(monkeypatch, user_limits=(0, 8000000))
    monkeypatch.setattr(health.history, "capped", lambda since: capped())
    [row] = health.quality_cap_check({})
    assert row["label"] == "Quality limit away from home"


def test_nothing_when_it_hardly_happens(monkeypatch):
    emby(monkeypatch)
    monkeypatch.setattr(health.history, "capped", lambda since: capped(pct=5, h=0.5, away=0))
    assert health.quality_cap_check({}) == []

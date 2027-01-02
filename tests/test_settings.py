"""dojo/settings.py: what the form becomes in ninjarr.env."""
import json

import common
import pytest
import settings

ENV = {"USENET_PROVIDERS": json.dumps([{"host": "news.example.org", "password": "kept"}]), "INDEXERS": json.dumps([{"url": "https://api.example.io", "apikey": "kept"}])}


def form(**more):
    return {"providers": [{"host": "news.example.org", "port": "563"}], "language": "German", **more}


def test_an_empty_password_or_key_keeps_the_saved_one():
    u = settings.build_updates(form(indexers=[{"name": "", "url": "https://api.example.io/"}]), ENV)
    [p], [i] = json.loads(u["USENET_PROVIDERS"]), json.loads(u["INDEXERS"])
    assert (p["password"], p["port"], p["maxConnections"]) == ("kept", 563, 20)
    assert i == {"name": "https://api.example.io", "url": "https://api.example.io", "apikey": "kept"}


def test_providers_share_the_load_or_go_in_order_and_backups_come_last():
    three = [{"host": f"{x}.example.org", "isBackup": x == "b"} for x in "abc"]
    order = lambda **how: [p["priority"] for p in json.loads(settings.build_updates(form(providers=three, **how), ENV)["USENET_PROVIDERS"])]
    assert order(usenet_balanced=True) == [0, 102, 0] and order(usenet_balanced=False) == [0, 102, 1]


@pytest.mark.parametrize("more, said", [
    ({"providers": []}, "add at least one usenet provider"),
    ({"providers": [{"host": "news.example.org", "port": "abc"}]}, "news.example.org: the port has to be a whole number"),
    ({"backup_keep": "many"}, "the number of backups to keep has to be a whole number"),
    ({"domain": "example"}, "doesn't look like a domain"),
    ({"domain": "example.org"}, "an e-mail for Let's Encrypt"),
    ({"sites": [{"host": "wiki.example.org", "target": "10.0.0.2:80"}]}, "need a domain"),
    ({"domain": "example.org", "acme_email": "a@example.org", "sites": [{"host": "emby.example.org", "target": "10.0.0.2:80"}]}, "already in use"),
    ({"domain": "example.org", "acme_email": "a@example.org", "sites": [{"host": "wiki.example.org", "target": "localhost:80"}]}, "would be Caddy itself"),
])
def test_what_is_wrong_is_said_in_words(more, said):
    with pytest.raises(ValueError, match=said):
        settings.build_updates(form(**more), ENV)


def test_an_apostrophe_cant_be_stored(tmp_path, monkeypatch):
    monkeypatch.setattr(common, "PENDING", tmp_path / "dojo" / "ninjarr.env")
    with pytest.raises(ValueError, match=r"^Opensubtitles pass: an apostrophe"):
        common.env_write({"OPENSUBTITLES_PASS": "it's"})
    common.env_write({"OPENSUBTITLES_PASS": "a $b #c"})
    common.env_write({"TZ": "Europe/Berlin"})
    assert common.env_parse(common.PENDING) == {"OPENSUBTITLES_PASS": "a $b #c", "TZ": "Europe/Berlin"}
    assert common.PENDING.stat().st_mode & 0o777 == 0o600 and [f.name for f in common.PENDING.parent.iterdir()] == ["ninjarr.env"]

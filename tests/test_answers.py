"""An app that doesn't answer isn't an app with nothing in it: its share is left out, said, and asked for again."""
import common
import health
import requests
import stack


class Answer:
    def __init__(self, code, body=None):
        self.status_code, self.ok, self.body = code, code < 400, body

    def json(self):
        return self.body


def apps(monkeypatch, answers):
    def call(name, path, env, method="GET", **kw):
        a = answers[name]
        if a is None:
            raise requests.ConnectionError()
        return a
    monkeypatch.setattr(common, "call", call)
    monkeypatch.setattr(common, "_cache", {})


def test_a_missing_answer_is_noted_and_asked_for_again_soon(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(common.time, "time", lambda: now[0])
    answers = {"sonarr": None, "radarr": Answer(200, [1, 2])}
    apps(monkeypatch, answers)

    def look():
        got = common.parallel({a: (lambda a=a: common.get_json(a, "/x", {}, [])) for a in answers})
        return got, common.silent_apps()
    assert common.cached("k", 600, look) == ({"sonarr": [], "radarr": [1, 2]}, ["sonarr"])
    answers["sonarr"] = Answer(200, [3])
    now[0] += 5
    assert common.cached("k", 600, look)[1] == ["sonarr"]       # a few pages at once share it
    now[0] += 6
    assert common.cached("k", 600, look) == ({"sonarr": [3], "radarr": [1, 2]}, [])
    answers["sonarr"] = None
    now[0] += 500
    assert common.cached("k", 600, look)[0]["sonarr"] == [3]    # a full answer is kept its whole time


def test_what_is_built_on_a_missing_answer_is_incomplete_too(monkeypatch):
    apps(monkeypatch, {"seerr": Answer(503)})

    def outer():
        common.cached("inner", 600, lambda: common.get_json("seerr", "/x", {}))
        return common.silent_apps()
    assert common.cached("a", 600, outer) == ["seerr"]
    assert common.cached("b", 600, outer) == ["seerr"]          # the inner one came from the cache


def test_not_found_is_an_answer(monkeypatch):
    apps(monkeypatch, {"seerr": Answer(404)})
    assert common.cached("a", 600, lambda: (common.get_json("seerr", "/x", {}, {}), common.silent_apps())) == ({}, [])


def test_the_library_says_unknown_instead_of_zero():
    raw = {"window": "7d", "hours": 168, "now": 1_800_000_000, "requests": [], "sonarr_history": [], "radarr_history": [],
           "activity": [], "played_items": [], "aio_stats": {}, "language": "",
           "library": {"files": [], "series": 0, "movies": 0, "checked": False,
                       "missing": {"episodes": 0, "episode_titles": [], "movies": 2, "movie_titles": [("Orbit Nine", "1")]}}}
    out = stack.compute_stack({**raw, "no_answer": ["sonarr"]})
    assert out["no_answer"] == ["Sonarr"] and out["library"]["missing"]["episodes"] is None and out["library"]["missing"]["movies"] == 2
    out = stack.compute_stack(raw)
    assert out["no_answer"] == [] and out["library"]["missing"]["episodes"] == 0


def test_the_hosts_check_going_quiet_is_said(monkeypatch):
    now = 1_800_000_000
    monkeypatch.setattr(health, "uptime", lambda: 86400)
    assert health.host_check(None) == [] and health.host_check({"written": now - 300}, now) == []
    [row] = health.host_check({"written": now - 3 * 86400}, now)
    assert row["status"] == "fail" and row["fix"]["job"] == "apply"
    monkeypatch.setattr(health, "uptime", lambda: 60)           # the VM just started: give it its time
    assert health.host_check({"written": now - 3 * 86400}, now) == []

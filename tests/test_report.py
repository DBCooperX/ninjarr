"""The "Report a problem" page (dojo/report.py) with a made-up Emby, and Dojo's view of the reports."""
import importlib
import json
import sys
import time

import pytest


class FakeResponse:
    def __init__(self, status=200, js=None):
        self.status_code, self._js, self.headers, self.content = status, js or {}, {"Content-Type": "application/json"}, b""

    def json(self):
        return self._js

    def raise_for_status(self):
        if self.status_code >= 400:
            import requests
            raise requests.HTTPError(str(self.status_code))


USER = "a" * 32


@pytest.fixture
def page(tmp_path, monkeypatch):
    for k, d in (("REPORTS_QUEUE", "queue"), ("REPORTS_OUT", "out"), ("REPORTS_PAGE", "page")):
        (tmp_path / d).mkdir()
        monkeypatch.setenv(k, str(tmp_path / d))
    monkeypatch.setenv("PREFERRED_LANGUAGE", "German")
    sys.modules.pop("report", None)
    report = importlib.import_module("report")
    monkeypatch.setattr(report.time, "sleep", lambda s: None)
    monkeypatch.setattr(report, "client_ip", lambda: "10.0.0.9")

    def post(url, json=None, headers=None, timeout=None):
        if url.endswith("/Users/AuthenticateByName"):
            if json == {"Username": "anna", "Pw": "right"}:
                return FakeResponse(200, {"User": {"Id": USER, "Name": "Anna"}, "AccessToken": "tok"})
            return FakeResponse(401)
        return FakeResponse(204)

    def get(url, params=None, headers=None, timeout=None):
        if url.endswith("/Items/123"):
            return FakeResponse(200, {"Id": "123", "Type": "Movie"})
        if "/Items/" in url and url.rsplit("/", 1)[-1].isdigit():
            return FakeResponse(404)
        return FakeResponse(200, {"Items": []})

    monkeypatch.setattr(report.requests, "post", post)
    monkeypatch.setattr(report.requests, "get", get)
    c = report.app.test_client()
    return report, c, tmp_path


H = {"X-Report": "1"}


def sign_in(c):
    r = c.post("/api/login", json={"user": "anna", "password": "right"}, headers=H)
    assert r.status_code == 200 and r.json["name"] == "Anna"


def test_needs_sign_in_and_its_own_header(page):
    report, c, _ = page
    assert c.get("/api/recent").status_code == 401
    sign_in(c)
    assert c.post("/api/report", json={"item": "123", "kind": "stops"}).status_code == 403   # no X-Report: not from the page


def test_wrong_logins_lock_the_device_for_a_while(page):
    report, c, _ = page
    codes = [c.post("/api/login", json={"user": "anna", "password": "nope"}, headers=H).status_code for _ in range(6)]
    assert codes[:4] == [401] * 4 and codes[4] == 429 and codes[5] == 429
    assert c.post("/api/login", json={"user": "anna", "password": "right"}, headers=H).status_code == 429


def test_a_report_goes_to_the_host_queue_checked(page):
    report, c, tmp = page
    sign_in(c)
    assert c.post("/api/report", json={"item": "123", "kind": "nonsense"}, headers=H).status_code == 400
    assert c.post("/api/report", json={"item": "../etc", "kind": "stops"}, headers=H).status_code == 400
    assert c.post("/api/report", json={"item": "999", "kind": "stops"}, headers=H).status_code == 404   # not theirs in Emby
    r = c.post("/api/report", json={"item": "123", "kind": "stops", "note": "stops at\nminute 40" + "x" * 400}, headers=H)
    rid = r.json["id"]
    q = json.loads((tmp / "queue" / f"{rid}-check").read_text())
    assert q["user"] == USER and q["item"] == "123" and q["kind"] == "stops" and "\n" not in q["note"] and len(q["note"]) == 300
    assert c.get(f"/api/report/{rid}").json["report"]["status"] == "queued"


def test_only_the_author_sees_a_report_and_may_replace_it_anyway(page):
    report, c, tmp = page
    sign_in(c)
    other = {"id": "1" * 16, "user": "b" * 32, "item": "123", "kind": "stops", "at": int(time.time()), "status": "done",
             "verdict": "damaged", "replaceable": True}
    mine = dict(other, id="2" * 16, user=USER, verdict="fine", replaceable=False, link="/mnt/x", type="Movie")
    for r in (other, mine):
        (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    assert c.get(f"/api/report/{'1' * 16}").status_code == 404
    assert c.post(f"/api/report/{'1' * 16}/replace", json={}, headers=H).status_code == 404
    got = c.get(f"/api/report/{'2' * 16}").json["report"]
    assert got["verdict"] == "fine" and "link" not in got and "user" not in got
    # a movie has no season to replace
    assert c.post(f"/api/report/{'2' * 16}/replace", json={"scope": "season"}, headers=H).status_code == 400
    # the check found nothing: replace anyway
    assert c.post(f"/api/report/{'2' * 16}/replace", json={}, headers=H).status_code == 200
    assert json.loads((tmp / "queue" / f"{'2' * 16}-replace").read_text()) == {"action": "replace", "id": "2" * 16, "user": USER, "scope": "episode"}
    assert c.get(f"/api/report/{'2' * 16}").json["report"]["status"] == "replacing"


def test_an_episode_can_be_replaced_with_its_season_or_series(page):
    report, c, tmp = page
    sign_in(c)
    r = {"id": "5" * 16, "user": USER, "item": "123", "kind": "wrong", "at": int(time.time()), "status": "waiting",
         "verdict": "ask_admin", "type": "Episode", "season": 3}
    (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    assert c.get(f"/api/report/{r['id']}").json["report"]["season"] == 3
    assert c.post(f"/api/report/{r['id']}/replace", json={"scope": "everything"}, headers=H).status_code == 400
    assert c.post(f"/api/report/{r['id']}/replace", json={"scope": "season"}, headers=H).status_code == 200
    assert json.loads((tmp / "queue" / f"{r['id']}-replace").read_text())["scope"] == "season"
    r.update(status="replaced")
    (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    assert c.post(f"/api/report/{r['id']}/replace", json={"scope": "series"}, headers=H).status_code == 409


def test_no_limits_on_reports_or_replacements(page):
    report, c, tmp = page
    sign_in(c)
    now = int(time.time())
    for i in range(20):
        (tmp / "out" / f"{i:016x}.json").write_text(json.dumps({"id": f"{i:016x}", "user": USER, "at": now, "status": "replaced", "replaced_at": now}))
    (tmp / "out" / f"{99:016x}.json").write_text(json.dumps({"id": f"{99:016x}", "user": USER, "at": now, "status": "done", "replaceable": True}))
    assert c.post(f"/api/report/{99:016x}/replace", json={}, headers=H).status_code == 200
    for i in range(15):
        assert c.post("/api/report", json={"item": "123", "kind": "stops"}, headers=H).status_code == 200


def test_dojo_reads_reports_and_drops_what_it_does_not_know(tmp_path, monkeypatch):
    import health
    monkeypatch.setattr(health, "STATE", tmp_path)
    d = tmp_path / "reports" / "out"
    d.mkdir(parents=True)
    now = int(time.time())
    good = {"id": "3" * 16, "user": USER, "name": "Anna", "item": "123", "kind": "wrong", "at": now, "status": "waiting",
            "verdict": "ask_admin", "title": "Sample Film (2020)", "findings": [{"code": "length_off", "detail": "42/95"}]}
    (d / "a.json").write_text(json.dumps(good))
    (d / "b.json").write_text(json.dumps(dict(good, id="nope")))
    (d / "c.json").write_text(json.dumps(dict(good, id="4" * 16, status="hacked")))
    (d / "d.json").write_text(json.dumps(dict(good, id="5" * 16, at=now - 40 * 86400)))
    (d / "e.json").write_text("{broken")
    got = health.viewer_reports(30)
    assert [r["id"] for r in got] == ["3" * 16]
    assert got[0]["findings"] == [{"code": "length_off", "detail": "42/95"}] and got[0]["verdict"] == "ask_admin"
    assert got[0]["details"] is False
    dd = tmp_path / "reports" / "details"
    dd.mkdir()
    (dd / f"{'3' * 16}.txt").write_text("every app's logs")
    assert health.viewer_reports(30)[0]["details"] is True


def test_a_replace_that_never_finished_may_be_pressed_again(page):
    report, c, tmp = page
    sign_in(c)
    now = int(time.time())
    r = {"id": "6" * 16, "user": USER, "item": "123", "kind": "stops", "at": now, "status": "replacing",
         "replacing_at": now, "type": "Episode", "season": 3}
    (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    # the host is working on it: the page says so and turns a second press away
    assert c.get(f"/api/report/{r['id']}").json["report"]["status"] == "replacing"
    assert c.post(f"/api/report/{r['id']}/replace", json={"scope": "series"}, headers=H).status_code == 409
    # cut off half an hour ago: it shows as failed and can be tried again
    r["replacing_at"] = now - 3600
    (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    assert c.get(f"/api/report/{r['id']}").json["report"]["status"] == "failed"
    assert c.post(f"/api/report/{r['id']}/replace", json={"scope": "series"}, headers=H).status_code == 200
    assert json.loads((tmp / "queue" / f"{r['id']}-replace").read_text())["scope"] == "series"


def cookie(c, report):
    raw = c.get_cookie("ninjarr_report").value
    return report.app.session_interface.get_signing_serializer(report.app).loads(raw)


def test_the_cookie_holds_no_emby_key_and_signing_out_ends_it(page):
    report, c, tmp = page
    sign_in(c)
    got = cookie(c, report)
    assert "tok" not in str(got) and "token" not in got and set(got) <= {"sid", "device", "_permanent"}
    assert "tok" in (tmp / "page" / "sign-ins.json").read_text()
    old = c.get_cookie("ninjarr_report").value
    assert c.post("/api/logout", headers=H).status_code == 200
    c.set_cookie("ninjarr_report", old)          # a copy of the cookie from before
    assert c.get("/api/reports").status_code == 401


def test_a_sign_in_emby_no_longer_takes_is_turned_away(page, monkeypatch):
    report, c, tmp = page
    sign_in(c)
    r = {"id": "7" * 16, "user": USER, "item": "123", "kind": "stops", "at": int(time.time()), "status": "done", "type": "Movie"}
    (tmp / "out" / f"{r['id']}.json").write_text(json.dumps(r))
    # Emby turns the key down (user disabled, deleted or signed out elsewhere)
    get = report.requests.get
    monkeypatch.setattr(report.requests, "get", lambda url, **kw: FakeResponse(401) if url.endswith(f"/Users/{USER}") else get(url, **kw))
    for rec in report._sign_ins.values():
        rec["checked"] = 0
    assert c.post(f"/api/report/{r['id']}/replace", json={}, headers=H).status_code == 401
    assert not (tmp / "queue" / f"{r['id']}-replace").exists()
    assert c.get("/api/reports").status_code == 401        # and it stays signed out


def test_the_cookie_is_secure_only_over_https_through_caddy(page, monkeypatch):
    report, c, _ = page
    monkeypatch.setattr(report, "from_caddy", lambda: True)
    c.post("/api/login", json={"user": "anna", "password": "right"}, headers={**H, "X-Forwarded-Proto": "https"})
    assert c.get_cookie("ninjarr_report").secure
    c2 = report.app.test_client()
    monkeypatch.setattr(report, "from_caddy", lambda: False)
    c2.post("/api/login", json={"user": "anna", "password": "right"}, headers={**H, "X-Forwarded-Proto": "https"})
    assert not c2.get_cookie("ninjarr_report").secure       # someone at home claiming HTTPS on port 1338


def test_many_devices_guessing_slows_every_try(page, monkeypatch):
    report, c, _ = page
    waits = []
    monkeypatch.setattr(report.time, "sleep", waits.append)
    now = time.time()
    report._failures.update({f"10.1.0.{i}": {"n": 4, "last": now, "until": 0} for i in range(13)})
    c.post("/api/login", json={"user": "anna", "password": "nope"}, headers=H)
    assert 3 in waits

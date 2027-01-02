"""dojo/notify.py: what gets announced, and that it's announced once."""
import notify
import pytest


class Seen:
    """push.json's memory, without the file."""
    def __init__(self):
        self.facts = {}

    def seen(self, key, default=None):
        return self.facts.get(key, default)

    def mark(self, key, value):
        self.facts[key] = value


@pytest.fixture
def said(monkeypatch):
    out = []
    monkeypatch.setattr(notify, "PUSH", Seen())
    monkeypatch.setattr(notify, "notify", lambda topic, title, body="", url="/", tag=None: out.append((topic, title, body)))
    monkeypatch.setattr(notify, "running_job", lambda: False)
    return out


def test_the_first_look_only_remembers(said, monkeypatch):
    entry = {"at": 100, "app": "sonarr", "state": "replaced", "by": "playback", "title": "Low Tide S01E02"}
    monkeypatch.setattr(notify, "cutcheck_entries", lambda days: [entry])
    notify.look_at_copies()
    assert said == []
    monkeypatch.setattr(notify, "cutcheck_entries", lambda days: [{**entry, "at": 200, "title": "Glasshouse S02E01"}, entry])
    notify.look_at_copies()
    notify.look_at_copies()
    assert [(t, title) for t, title, _ in said] == [("broken", "Replaced a damaged copy")] and said[0][2].startswith("Glasshouse S02E01 broke")


def test_nothing_yet_still_counts_as_a_first_look(said, monkeypatch):
    monkeypatch.setattr(notify, "namefix_entries", lambda days: [])
    notify.look_at_imports()
    monkeypatch.setattr(notify, "namefix_entries", lambda days: [{"at": 50, "state": "fixed", "files": 1, "title": "Low Tide"}])
    notify.look_at_imports()
    assert said == [("broken", "Fixed a stuck import", "Low Tide: a file had broken names; it's in the library now.")]


def test_a_copy_you_replaced_yourself_is_no_news(said, monkeypatch):
    notify.PUSH.mark("cutcheck", 1)
    monkeypatch.setattr(notify, "cutcheck_entries", lambda days: [{"at": 9, "app": "radarr", "state": "replaced", "by": "you", "title": "x"}])
    notify.look_at_copies()
    assert said == [] and notify.PUSH.seen("cutcheck") == 9


def test_broken_has_to_fail_twice_and_all_good_is_said_once(said, monkeypatch):
    checks = []
    monkeypatch.setattr(notify, "shared_health", lambda env: checks)
    watch = notify.Broken()
    checks[:] = [{"label": "Sonarr", "status": "fail", "detail": "not answering"}]
    watch.look({})
    assert said == []
    watch.look({})
    watch.look({})
    assert said == [("broken", "Something's wrong", "Sonarr: not answering")]
    checks[:] = []
    watch.look({})
    watch.look({})
    assert said[1:] == [("broken", "All good again", "Sonarr: working again.")]


def test_what_fails_while_a_job_runs_doesnt_count(said, monkeypatch):
    monkeypatch.setattr(notify, "shared_health", lambda env: [{"label": "Sonarr", "status": "fail", "detail": ""}])
    watch = notify.Broken()
    watch.look({})
    monkeypatch.setattr(notify, "running_job", lambda: True)
    watch.look({})
    monkeypatch.setattr(notify, "running_job", lambda: False)
    watch.look({})
    assert said == []


def test_a_restart_and_an_app_out_of_memory(said, monkeypatch):
    hs = {"reboot_required": True, "reboot_packages": ["linux-image"], "memory": {"oom": [{"app": "emby", "at": 5}]}}
    monkeypatch.setattr(notify, "host_status", lambda: hs)
    notify.look_at_host({"AUTO_REBOOT": "no"})
    notify.look_at_host({"AUTO_REBOOT": "no"})
    assert said == [("restart", "A restart is due", "A security update (linux-image) needs one. Home → Restart now.")]
    hs["memory"]["oom"].append({"app": "sonarr", "at": 9})
    notify.look_at_host({})
    assert said[-1][1] == "Sonarr ran out of memory"


def test_a_copy_that_keeps_failing_is_said_once_per_backup(said, monkeypatch):
    monkeypatch.setattr(notify, "list_backups", lambda env: [])
    state = {"ok": False, "at": 100, "name": "ninjarr-20270102-043754.tar.gz.gpg", "message": "the copy didn't go up yet"}
    monkeypatch.setattr(notify, "drive_state", lambda env: state)
    notify.look_at_backups({})
    state["at"] = 3700                      # the hourly try of the same backup
    notify.look_at_backups({})
    assert len(said) == 1
    state.update(at=90000, name="ninjarr-20270103-043754.tar.gz.gpg")
    notify.look_at_backups({})
    assert len(said) == 2

"""lib/reports.sh report_replace: the report says "replacing" before any work, and the log names the choice."""
import json
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib"


def run(tmp, status, scope, extra=None, fail=False):
    out = tmp / "reports" / "out"
    out.mkdir(parents=True, exist_ok=True)
    r = {"id": "7" * 16, "user": "a" * 32, "item": "1", "status": status, "link": "/t", **(extra or {})}
    (out / f"{r['id']}.json").write_text(json.dumps(r))
    seen = tmp / "seen"
    script = f'''ROOT="{tmp}"; . "{LIB}/core.sh"; . "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"; . "{LIB}/arr.sh"
REPORTS_DIR="{tmp}/reports"; mkdir -p "$ROOT/.state"
report_link() {{ cat "$REPORTS_DIR/out/{r['id']}.json" >"{seen}"; printf /lib/x; }}
cut_replace_scope() {{ {"return 1" if fail else 'printf "replaced\\\\tShow\\\\tsonarr\\\\t/lib/x\\\\n"'}; }}
cut_log() {{ :; }}
report_replace {r['id']} 0 {scope}'''
    p = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    final = json.loads((out / f"{r['id']}.json").read_text())
    return p.stdout, final, json.loads(seen.read_text()) if seen.exists() else None


def test_replacing_is_written_first_and_the_choice_is_logged(tmp_path):
    log, final, during = run(tmp_path, "done", "series")
    assert during["status"] == "replacing" and during["scope"] == "series" and during["replacing_at"] > 0
    assert final["status"] == "replaced" and final["scope"] == "series" and final["replaced_n"] == 1
    assert "replace series" in log and "series → 1 replaced" in log


def test_a_failed_replace_keeps_when_it_started(tmp_path):
    _, final, _ = run(tmp_path, "done", "season", fail=True)
    assert final["status"] == "failed" and final["replacing_at"] > 0


def test_a_replace_in_progress_is_left_alone_until_it_is_stale(tmp_path):
    import time
    log, final, during = run(tmp_path, "replacing", "series", {"replacing_at": int(time.time())})
    assert during is None and final["status"] == "replacing" and log == ""
    log, final, during = run(tmp_path / "b", "replacing", "series", {"replacing_at": int(time.time()) - 3600})
    assert final["status"] == "replaced"


def lang_run(tmp, found, scope="season"):
    out = tmp / "reports" / "out"
    out.mkdir(parents=True, exist_ok=True)
    r = {"id": "8" * 16, "user": "a" * 32, "item": "1", "kind": "language", "status": "done", "verdict": "language_missing", "link": "/t"}
    (out / f"{r['id']}.json").write_text(json.dumps(r))
    calls = tmp / "calls"
    script = f'''ROOT="{tmp}"; . "{LIB}/core.sh"; . "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"; . "{LIB}/arr.sh"
REPORTS_DIR="{tmp}/reports"; mkdir -p "$ROOT/.state"; PREFERRED_LANGUAGE=German
report_link() {{ printf /lib/x; }}
report_lang_find() {{ echo "find $2" >>"{calls}"; {"return 1" if found is None else f"echo {found}"}; }}
cut_replace_scope() {{ echo "replace $2" >>"{calls}"; printf "replaced\\tShow\\tsonarr\\t/lib/x\\n"; }}
cut_log() {{ :; }}
report_replace {r['id']} 0 {scope}'''
    p = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    return p.stdout, json.loads((out / f"{r['id']}.json").read_text()), calls.read_text().splitlines() if calls.exists() else []


def test_wrong_language_is_only_replaced_when_a_copy_with_it_exists(tmp_path):
    log, final, calls = lang_run(tmp_path / "none", 0)
    assert calls == ["find season"] and final["status"] == "no_language" and "0 release(s) with German" in log
    log, final, calls = lang_run(tmp_path / "some", 3)
    assert calls == ["find season", "replace season"] and final["status"] == "replaced"
    _, final, calls = lang_run(tmp_path / "down", None)
    assert calls == ["find season"] and final["status"] == "failed"


def test_lang_find_counts_releases_in_the_language_that_the_app_would_take(tmp_path):
    data = tmp_path / "data"
    rel = [
        {"title": "Show.S01E02.GERMAN.1080p", "languages": [{"name": "German"}], "rejected": False},
        {"title": "Show.S01E02.MULTi.1080p", "languages": [{"name": "Unknown"}], "customFormats": [{"name": "German Audio"}], "rejected": False},
        {"title": "Show.S01E02.GERMAN.blocked", "languages": [{"name": "German"}], "rejected": True},
        {"title": "Show.S01E02.1080p", "languages": [{"name": "English"}], "rejected": False},
    ]
    calls = tmp_path / "calls"
    script = f'''ROOT="{tmp_path}"; . "{LIB}/core.sh"; . "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"; . "{LIB}/arr.sh"
NINJARR_DATA="{data}"; PREFERRED_LANGUAGE=German
arr_use() {{ BASE=http://sonarr/api/v3; API_KEY=k; }}
api() {{
  echo "$1 ${{2#http://sonarr/api/v3}} ${{API_TIMEOUT:-}}" >>"{calls}"
  case "$2" in
    */series) echo '[{{"id":7,"path":"/library/tv/Show"}}]' ;;
    */episodefile\\?seriesId=7) echo '[{{"id":2,"seasonNumber":1,"path":"/library/tv/Show/Season 1/e02.mkv"}}]' ;;
    */episode\\?seriesId=7) echo '[{{"id":12,"episodeFileId":2}}]' ;;
    */release*) echo '{json.dumps(rel)}' ;;
  esac
}}
report_lang_find "{data}/library/tv/Show/Season 1/e02.mkv" "$1"'''
    for scope, q in (("episode", "GET /release?episodeId=12 300"), ("season", "GET /release?seriesId=7&seasonNumber=1 300")):
        calls.write_text("")
        out = subprocess.run(["bash", "-c", script, "x", scope], capture_output=True, text=True, check=True).stdout
        assert out.strip() == "2"
        assert calls.read_text().splitlines()[-1] == q


def queue_replace(tmp, emby_user):
    """run_reports with one replace press in the queue; Emby answers /Users/<id> with emby_user (None: fails)."""
    rid, uid = "8" * 16, "a" * 32
    d = tmp / ".state" / "reports"
    (d / "out").mkdir(parents=True)
    (d / "queue").mkdir()
    (d / "out" / f"{rid}.json").write_text(json.dumps({"id": rid, "user": uid, "item": "1", "status": "done", "link": "/t"}))
    (d / "queue" / f"{rid}-replace").write_text(json.dumps({"action": "replace", "id": rid, "user": uid, "scope": "episode"}))
    answer = "return 1" if emby_user is None else f"echo '{json.dumps(emby_user)}'"
    script = f'''ROOT="{tmp}"; . "{LIB}/core.sh"; . "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"
report_emby() {{ {answer}; }}
report_replace() {{ echo "REPLACED $1"; }}
run_reports'''
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True).stdout


def test_a_replace_from_a_disabled_or_gone_emby_user_is_refused(tmp_path):
    assert "REPLACED" in queue_replace(tmp_path / "a", {"Id": "a" * 32, "Policy": {"IsDisabled": False}})
    assert "refused" in queue_replace(tmp_path / "b", {"Id": "a" * 32, "Policy": {"IsDisabled": True}})
    assert "refused" in queue_replace(tmp_path / "c", None)

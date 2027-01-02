"""lib/apps.sh: every Emby user gets the full Auto quality away from home, once."""
import json
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "apps.sh"
FULL = 120000000


def user(uid, q=None, **policy):
    p = {"IsAdministrator": False, "EnableMediaConversion": True, **policy}
    if q is not None:
        p["AutoRemoteQuality"] = q
    return {"Id": uid, "Name": uid, "Policy": p}


def run(tmp_path, users, env="", fail_post=""):
    """emby_auto_quality against a stand-in Emby: prints each POST as 'id policy-json'"""
    state = tmp_path / ".state"
    state.mkdir(exist_ok=True)
    (tmp_path / "users.json").write_text(json.dumps(users))
    script = f'''
. "{LIB}"
ROOT="{tmp_path}"; EMBY_API_KEY=k; {env}
http() {{
  case "$1 $2" in
    "GET $EMBY/Users") cat "{tmp_path}/users.json" ;;
    "POST $EMBY/Users/"*/Policy) id=${{2#$EMBY/Users/}}; id=${{id%/Policy}}
      [[ "$id" == "{fail_post}" ]] && return 1; printf '%s %s\\n' "$id" "$3" >>"{tmp_path}/posts" ;;
    *) return 1 ;;
  esac
}}
emby_auto_quality
'''
    subprocess.run(["bash", "-c", script], check=True, capture_output=True, text=True)
    posts = tmp_path / "posts"
    got = [(x.split(" ", 1)[0], json.loads(x.split(" ", 1)[1])) for x in posts.read_text().splitlines()] if posts.exists() else []
    if posts.exists():
        posts.unlink()
    return got


def marked(tmp_path):
    return dict(x.split("\t") for x in (tmp_path / ".state" / "emby-quality").read_text().splitlines())


def test_each_user_gets_it_once_with_the_rest_of_their_policy_kept(tmp_path):
    got = run(tmp_path, [user("a1", 10000000), user("b2", EnableMediaConversion=False)])
    assert got == [("a1", {"IsAdministrator": False, "EnableMediaConversion": True, "AutoRemoteQuality": FULL}),
                   ("b2", {"IsAdministrator": False, "EnableMediaConversion": False, "AutoRemoteQuality": FULL})]
    assert marked(tmp_path) == {"a1": str(FULL), "b2": str(FULL)}
    # the next run: nothing to do
    assert run(tmp_path, [user("a1", FULL), user("b2", FULL)]) == []


def test_a_user_already_at_full_is_only_noted(tmp_path):
    assert run(tmp_path, [user("a1", FULL)]) == []
    assert marked(tmp_path) == {"a1": str(FULL)}


def test_a_user_added_later_gets_it_and_one_changed_in_emby_keeps_the_change(tmp_path):
    run(tmp_path, [user("a1", 10000000)])
    got = run(tmp_path, [user("a1", 8000000), user("new", 3000000)])
    assert [x[0] for x in got] == ["new"]
    assert marked(tmp_path) == {"a1": str(FULL), "new": str(FULL)}


def test_emby_refusing_leaves_the_user_for_the_next_run(tmp_path):
    run(tmp_path, [user("a1", 1), user("b2", 1)], fail_post="a1")
    assert marked(tmp_path) == {"b2": str(FULL)}
    assert [x[0] for x in run(tmp_path, [user("a1", 1), user("b2", FULL)])] == ["a1"]


def test_off_or_no_key_touches_nothing(tmp_path):
    assert run(tmp_path, [user("a1", 1)], env="FULL_QUALITY=no") == []
    assert run(tmp_path, [user("a1", 1)], env="EMBY_API_KEY=") == []
    assert not (tmp_path / ".state" / "emby-quality").exists()


def test_odd_answers_give_nothing(tmp_path):
    assert run(tmp_path, {"error": "x"}) == []
    assert run(tmp_path, [{"Id": "x"}, {"Policy": {}}]) == []

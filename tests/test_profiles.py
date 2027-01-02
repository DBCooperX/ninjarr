"""lib/arr.sh: only the quality profiles Sonarr and Radarr come with are cleared away."""
import json
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "arr.sh"


def run(tmp_path, profiles, titles):
    (tmp_path / "qualityprofile").write_text(json.dumps([{"id": i, "name": n} for i, n in profiles]))
    (tmp_path / "series").write_text(json.dumps([{"id": i, "title": f"T{i}", "qualityProfileId": p} for i, p in titles]))
    script = f"""set -Eeuo pipefail
. "{LIB}"
info() {{ echo "info $*"; }}
api() {{ local p=${{2#x/}}; case "$1 $p" in
    GET\\ series/*) jq -c --argjson i "${{p#series/}}" '.[] | select(.id == $i)' "{tmp_path}/series" ;;
    GET*) cat "{tmp_path}/$p" ;;
    PUT*) echo "$p $3" >>"{tmp_path}/calls" ;;
    DELETE*) echo "delete $p" >>"{tmp_path}/calls" ;; esac; }}
APP=sonarr APP_NAME=Sonarr BASE=x
arr_stock_profiles 7; echo done"""
    out = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True).stdout
    calls = tmp_path / "calls"
    return out, calls.read_text().splitlines() if calls.exists() else []


def test_own_profiles_and_their_titles_stay(tmp_path):
    out, calls = run(tmp_path, [(1, "Any"), (4, "HD - 720p/1080p"), (7, "ninjarr"), (9, "Kids"), (12, "Anime 1080p")],
                     [(20, 1), (21, 7), (22, 9), (23, 4)])
    assert out == "info Sonarr: 2 title(s) moved to the 'ninjarr' profile\ndone\n"
    assert [c.split(" ", 1)[0] for c in calls[:2]] == ["series/20", "series/23"]
    assert json.loads(calls[0].split(" ", 1)[1])["qualityProfileId"] == 7
    assert calls[2:] == ["delete qualityprofile/1", "delete qualityprofile/4"]


def test_nothing_to_do_without_stock_profiles(tmp_path):
    assert run(tmp_path, [(7, "ninjarr"), (9, "Kids")], [(22, 9)]) == ("done\n", [])

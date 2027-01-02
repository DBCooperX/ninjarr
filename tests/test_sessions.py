"""lib/sessions.sh: Emby sessions left "playing" after the player went away."""
import json
import subprocess
import time
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib" / "sessions.sh"
DEV = "c9efdc5f-2d6e-443a-b1de-c0dfadec9720"
NOW = 1765674000  # 2025-12-14T01:00:00Z


def bash(script, stdin="", env=None):
    return subprocess.run(["bash", "-c", f'. "{LIB.parent}/core.sh"; . "{LIB}"\n{script}'], input=stdin, capture_output=True, text=True,
                          check=True, env=env).stdout


def session(last, playing=True, **kw):
    s = {"Id": "s1", "UserId": "u1", "UserName": "guest", "DeviceId": DEV, "DeviceName": "Google Chrome Android",
         "Client": "Emby Web", "ApplicationVersion": "4.10.3.0", "LastActivityDate": last,
         "PlayState": {"PositionTicks": 40147072197, "IsPaused": False, "PlaySessionId": "ps1"}}
    if playing:
        s["NowPlayingItem"] = {"Id": "35922997", "Name": "Pilot", "SeriesName": "Example Show"}
    s.update(kw)
    return s


def test_only_quiet_sessions_that_still_show_something_playing():
    sessions = [session("2025-12-14T00:20:46.2946845Z"),                       # 40 min quiet → ended
                session("2025-12-14T00:45:00.0000000Z", DeviceId="b"),        # 15 min → still fine
                session("2025-12-13T20:00:00Z", playing=False, DeviceId="c")]  # nothing playing
    got = bash(f"sessions_quiet {NOW}", json.dumps(sessions))
    assert got == f"u1\tguest\t{DEV}\tGoogle Chrome Android\tEmby Web\t4.10.3.0\t35922997\tExample Show – Pilot\t\n"


def test_no_sessions_or_bad_answer_gives_nothing():
    assert bash(f"sessions_quiet {NOW}", "[]") == ""
    assert bash(f"sessions_quiet {NOW}", "") == ""


def test_sign_in_and_play_session_are_the_newest_ones_emby_logged_for_that_device(tmp_path):
    logs = tmp_path / "appdata" / "emby" / "logs"
    logs.mkdir(parents=True)
    line = ("2025-12-14 01:07:39.175 Info PlaystateService: http/1.1 POST http://emby.example.org/emby/Sessions/Playing/"
            f"Progress?X-Emby-Client=Emby Web&X-Emby-Device-Id={DEV}&X-Emby-Client-Version=4.10.3.0&X-Emby-Token="
            "‌{tok}‌&reqformat=json. Source Ip: 192.0.2.1\n")
    old, new = "a" * 32, "b" * 32
    (logs / "embyserver-1.txt").write_text(line.format(tok=old))
    hls = (f"GET http://emby.example.org/emby/videos/35922997/master.m3u8?DeviceId={DEV}&MediaSourceId=mediasource_35922997"
           "&PlaySessionId={ps}&api_key=x\n")
    (logs / "embyserver-1.txt").write_text(line.format(tok=old) + hls.format(ps="1" * 32))
    (logs / "embyserver.txt").write_text(hls.format(ps="2" * 32) + line.format(tok=new)
                                         + line.format(tok="c" * 32).replace(DEV, "other") + hls.format(ps="3" * 32).replace(DEV, "x"))
    subprocess.run(["touch", "-d", "1 hour ago", str(logs / "embyserver-1.txt")], check=True)
    assert bash(f'NINJARR_DATA="{tmp_path}" sessions_logged {DEV}') == f"{new}\t{'2' * 32}\n"
    r = subprocess.run(["bash", "-c", f'. "{LIB}"; NINJARR_DATA="{tmp_path}" sessions_logged unknown-device'])
    assert r.returncode != 0
    # a sign-in but no play session: nothing to stop with
    (logs / "embyserver-1.txt").unlink()
    (logs / "embyserver.txt").write_text(line.format(tok=new))
    r = subprocess.run(["bash", "-c", f'. "{LIB}"; NINJARR_DATA="{tmp_path}" sessions_logged {DEV}'])
    assert r.returncode != 0


def test_tidy_reports_stopped_as_that_player_at_the_saved_position(tmp_path):
    logs = tmp_path / "appdata" / "emby" / "logs"
    logs.mkdir(parents=True)
    (logs / "embyserver-1.txt").write_text(f"GET x?X-Emby-Device-Id={DEV}&X-Emby-Token={'d' * 32}&reqformat=json.\n"
                                           f"GET y/master.m3u8?DeviceId={DEV}&PlaySessionId={'e' * 32}&api_key=z\n")
    subprocess.run(["touch", "-d", "1 hour ago", str(logs / "embyserver-1.txt")], check=True)
    (logs / "embyserver.txt").write_text("GET other devices only, since the player went quiet\n")
    (tmp_path / ".state").mkdir()
    (tmp_path / "sessions.json").write_text(json.dumps([session("2020-01-01T00:00:00Z")]))
    (tmp_path / "item.json").write_text(json.dumps({"UserData": {"PlaybackPositionTicks": 10688240000}}))
    calls = tmp_path / "calls"
    # a stand-in curl: answers like Emby, writes down every call
    (tmp_path / "curl").write_text(f'''#!/bin/bash
printf '%s\\n' "$*" >>"{calls}"
case "$*" in
  *"/Sessions/Playing/Stopped"*) [ -f "{tmp_path}/keep" ] || echo "[]" >"{tmp_path}/sessions.json"; printf '\\n204' ;;
  *"/Sessions"*) cat "{tmp_path}/sessions.json"; printf '\\n200' ;;
  *"/Users/u1/Items/35922997"*) cat "{tmp_path}/item.json"; printf '\\n200' ;;
  *) printf '\\n404' ;;
esac
''')
    (tmp_path / "curl").chmod(0o755)
    core = LIB.parent / "core.sh"
    # the way host-status runs it: bootstrap's set -Eeuo pipefail, called with || true
    script = (f'set -Eeuo pipefail; PATH="{tmp_path}:$PATH"; . "{core}"; . "{LIB}"; LOG=/dev/null; ROOT="{tmp_path}"; '
              f'NINJARR_DATA="{tmp_path}"; EMBY=http://emby/emby; EMBY_API_KEY=k; sessions_tidy || true')
    subprocess.run(["bash", "-c", script], check=True)
    stop = [c for c in calls.read_text().splitlines() if "Playing/Stopped" in c]
    assert len(stop) == 1
    assert f"X-Emby-Token: {'d' * 32}" in stop[0] and f'DeviceId="{DEV}"' in stop[0]
    assert '{"ItemId":"35922997","PositionTicks":10688240000,"PlaySessionId":"' + "e" * 32 + '"}' in stop[0]
    row = (tmp_path / ".state" / "sessions.tsv").read_text().split("\t")
    assert row[1:] == ["guest", "Google Chrome Android", "Example Show – Pilot", "ended\n"]

    # Emby answers OK but keeps the session: written down as kept, not tried again for a day
    (tmp_path / "keep").touch()
    (tmp_path / "sessions.json").write_text(json.dumps([session("2020-01-01T00:00:00Z")]))
    subprocess.run(["bash", "-c", script], check=True)
    subprocess.run(["bash", "-c", script], check=True)
    rows = (tmp_path / ".state" / "sessions.tsv").read_text().splitlines()
    assert [r.split("\t")[-1] for r in rows] == ["ended", "kept"]


def test_a_player_standing_still_at_the_end_gets_emby_s_stop_after_30_minutes(tmp_path):
    (tmp_path / ".state").mkdir()
    tv = session("2025-12-14T00:59:50Z", DeviceId="tv", DeviceName="Samsung Smart TV", Id="s-tv")
    tv["NowPlayingItem"]["RunTimeTicks"] = 12975680000
    tv["PlayState"]["PositionTicks"] = 12975560000
    moving = session("2025-12-14T00:59:50Z", DeviceId="other", Id="s-other")
    moving["NowPlayingItem"]["RunTimeTicks"] = 12975680000
    moving["PlayState"]["PositionTicks"] = 6000000000            # mid-episode: never touched
    (tmp_path / "sessions.json").write_text(json.dumps([tv, moving]))
    calls = tmp_path / "calls"
    (tmp_path / "curl").write_text(f'''#!/bin/bash
printf '%s\\n' "$*" >>"{calls}"
case "$*" in
  *"/Playing/Stop"*) printf '\\n204' ;;
  *"/Sessions"*) cat "{tmp_path}/sessions.json"; printf '\\n200' ;;
  *) printf '\\n404' ;;
esac
''')
    (tmp_path / "curl").chmod(0o755)
    core = LIB.parent / "core.sh"

    def run(at):                 # the TV checks in all the time
        for x in (tv, moving):
            x["LastActivityDate"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at - 10))
        (tmp_path / "sessions.json").write_text(json.dumps([tv, moving]))
        subprocess.run(["bash", "-c", f'set -Eeuo pipefail; PATH="{tmp_path}:$PATH"; date() {{ [ "$1" = +%s ] && echo {at} || command date "$@"; }}; '
                        f'. "{core}"; . "{LIB}"; LOG=/dev/null; ROOT="{tmp_path}"; NINJARR_DATA="{tmp_path}"; '
                        f'EMBY=http://emby/emby; EMBY_API_KEY=k; sessions_tidy || true'], check=True)

    def stops():
        return [c for c in calls.read_text().splitlines() if "/Playing/Stop" in c]

    run(NOW)                     # first seen at the end
    run(NOW + 25 * 60)           # 25 minutes, same spot
    assert stops() == []
    run(NOW + 30 * 60)           # 30 minutes: Emby's Stop for the TV only
    assert len(stops()) == 1 and "/Sessions/s-tv/Playing/Stop" in stops()[0]
    assert (tmp_path / ".state" / "sessions.tsv").read_text().split("\t")[-1] == "stopped-at-end\n"
    assert (tmp_path / ".state" / "sessions.atend").read_text() == ""


def test_a_player_that_moves_starts_the_clock_again():
    tv = session("2025-12-14T00:59:50Z")
    tv["NowPlayingItem"]["RunTimeTicks"] = 12975680000
    tv["PlayState"]["PositionTicks"] = 12975000000
    got = bash(f"sessions_at_end {NOW}", json.dumps([tv]))
    assert got.split("\t")[:4] == [DEV, "s1", "35922997", "12975000000"]
    quiet = dict(tv, LastActivityDate="2025-12-13T20:00:00Z")   # gone quiet: the other path handles it
    assert bash(f"sessions_at_end {NOW}", json.dumps([quiet])) == ""
    credits = json.loads(json.dumps(tv))
    credits["PlayState"]["PositionTicks"] = 12975680000 - 600000000   # a minute before the end: still watching
    assert bash(f"sessions_at_end {NOW}", json.dumps([credits])) == ""


def test_a_paused_player_is_left_alone_until_it_has_been_silent_for_two_hours():
    paused = session("2025-12-13T23:10:00Z")                     # paused, silent for 1 h 50 min
    paused["PlayState"]["IsPaused"] = True
    paused["NowPlayingItem"]["RunTimeTicks"] = 12975680000
    assert bash(f"sessions_quiet {NOW}", json.dumps([paused])) == ""
    paused["LastActivityDate"] = "2025-12-13T22:50:00Z"          # 2 h 10 min: a TV switched off while paused
    assert bash(f"sessions_quiet {NOW}", json.dumps([paused])).split("\t")[1] == "guest"
    paused["LastActivityDate"] = "2025-12-14T00:59:50Z"
    paused["PlayState"]["PositionTicks"] = 12975680000
    assert bash(f"sessions_at_end {NOW}", json.dumps([paused])) == ""

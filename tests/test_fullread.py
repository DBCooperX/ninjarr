"""lib/cutcheck.sh verify_files: files that broke while playing are read in full and settled on their own."""
import subprocess
import time
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib"

FAKE = r'''
info() { :; }; ok() { :; }; warn() { :; }
report_full_read() { echo "$1" >>"$ROOT/reads"; cat "$ROOT/verdict"; }
report_log_zeros() { cat "$ROOT/zeros" 2>/dev/null || true; }
report_emby() { cat "$ROOT/sessions" 2>/dev/null || echo '[]'; }
cut_replace() { echo "$1" >>"$ROOT/replaced"; printf 'replaced\tShow.S01E01.PACK\tsonarr\n'; }
'''


def setup(tmp, verdict, sessions="[]", zeros=""):
    data = tmp / "data"
    d = data / "library" / "tv" / "Show" / "Season 1"
    d.mkdir(parents=True, exist_ok=True)
    link = d / "e01.mkv"
    if not link.is_symlink():
        link.symlink_to("/mnt/aiostreams/usenet/by-id/abc/e01.mkv")
    (tmp / ".state").mkdir(exist_ok=True)
    (tmp / "verdict").write_text(verdict)
    (tmp / "sessions").write_text(sessions)
    (tmp / "zeros").write_text(zeros)
    rev = tmp / ".state" / "cutcheck.review"
    if not rev.exists():
        rev.write_text(f"{int(time.time()) - 60}\taaaaaaaaaaaa\t{link}\t/mnt/aiostreams/usenet/by-id/abc/e01.mkv\n")
    return data, link


def run(tmp, data, fn="verify_files"):
    script = f'''. "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"
{FAKE}
ROOT="{tmp}"; NINJARR_DATA="{data}"
{fn}'''
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True).stdout


def state(tmp, name):
    f = tmp / ".state" / name
    return f.read_text() if f.exists() else ""


def test_plays_through_counts_as_keep(tmp_path):
    data, link = setup(tmp_path, "ok")
    run(tmp_path, data)
    assert (tmp_path / "reads").read_text() == "/library/tv/Show/Season 1/e01.mkv\n"
    assert state(tmp_path, "cutcheck.review") == ""
    assert f"\tok\t{link}\t" in state(tmp_path, "cutcheck.checked")
    assert state(tmp_path, "cutcheck.verified").split("\t")[1] == "fine"
    assert not (tmp_path / "replaced").exists()


def test_breaks_is_replaced_and_logged_as_playback(tmp_path):
    data, link = setup(tmp_path, "broken 12")
    run(tmp_path, data)
    assert (tmp_path / "replaced").read_text() == f"{link}\n"
    assert state(tmp_path, "cutcheck.review") == ""
    tsv = state(tmp_path, "cutcheck.tsv").rstrip("\n").split("\t")
    assert tsv[1:] == ["sonarr", "replaced", "Show.S01E01.PACK", "e01.mkv", "playback"]
    assert state(tmp_path, "cutcheck.verified").split("\t")[1] == "replaced"


def test_zeros_aiostreams_served_during_the_read_count_as_broken(tmp_path):
    data, link = setup(tmp_path, "ok", zeros="150011904")
    run(tmp_path, data)
    assert (tmp_path / "replaced").exists()


def test_a_read_that_cant_finish_waits_for_you_and_isnt_read_again_today(tmp_path):
    data, link = setup(tmp_path, "")
    run(tmp_path, data)
    assert "aaaaaaaaaaaa" in state(tmp_path, "cutcheck.review")
    assert state(tmp_path, "cutcheck.verify").split("\t")[:2] == ["aaaaaaaaaaaa", "unclear"]
    run(tmp_path, data)
    assert (tmp_path / "reads").read_text().count("\n") == 1


def test_over_the_daily_limit_damage_waits_for_you(tmp_path):
    data, link = setup(tmp_path, "broken 12")
    now = int(time.time())
    (tmp_path / ".state" / "cutcheck.tsv").write_text(
        "".join(f"{now - 60}\tsonarr\treplaced\tOther{i}\tx.mkv\tfullread\n" for i in range(10)))
    run(tmp_path, data)
    assert not (tmp_path / "replaced").exists()
    assert "aaaaaaaaaaaa" in state(tmp_path, "cutcheck.review")
    assert state(tmp_path, "cutcheck.verify").split("\t")[1] == "damaged"


def test_nothing_is_read_while_someone_watches(tmp_path):
    data, link = setup(tmp_path, "ok", sessions='[{"NowPlayingItem": {"Name": "x"}}, {}]')
    run(tmp_path, data)
    assert not (tmp_path / "reads").exists()
    assert "aaaaaaaaaaaa" in state(tmp_path, "cutcheck.review")


def test_keep_or_replace_by_hand_drops_the_full_read_state(tmp_path):
    data, link = setup(tmp_path, "")
    run(tmp_path, data)
    run(tmp_path, data, "keep_file aaaaaaaaaaaa")
    assert state(tmp_path, "cutcheck.verify") == ""
    assert state(tmp_path, "cutcheck.review") == ""


def test_auto_replace_off_damage_waits_for_you(tmp_path):
    data, link = setup(tmp_path, "broken 12")
    script_env = "AUTO_REPLACE=no; "
    script = f'''. "{LIB}/cutcheck.sh"; . "{LIB}/reports.sh"
{FAKE}
ROOT="{tmp_path}"; NINJARR_DATA="{data}"; {script_env}
verify_files'''
    subprocess.run(["bash", "-c", script], check=True)
    assert not (tmp_path / "replaced").exists()
    assert state(tmp_path, "cutcheck.verify").split("\t")[1] == "damaged"


def test_replace_by_hand_and_viewer_reports_dont_count_toward_the_daily_limit(tmp_path):
    data, link = setup(tmp_path, "broken 12")
    now = int(time.time())
    (tmp_path / ".state" / "cutcheck.tsv").write_text(
        "".join(f"{now - 60}\tsonarr\treplaced\tOther{i}\tx.mkv\t{'you' if i % 2 else 'report'}\n" for i in range(12)))
    run(tmp_path, data)
    assert (tmp_path / "replaced").exists()


def test_queue_adds_a_file_once(tmp_path):
    data, link = setup(tmp_path, "ok")
    (tmp_path / ".state" / "cutcheck.review").write_text("")
    run(tmp_path, data, f'cut_queue "{link}" zeros; cut_queue "{link}" breaks')
    rows = [r.split("\t") for r in state(tmp_path, "cutcheck.review").splitlines()]
    assert len(rows) == 1 and rows[0][2:] == [str(link), "/mnt/aiostreams/usenet/by-id/abc/e01.mkv", "zeros"]


def test_upgrade_drops_the_quick_reads_list_but_keeps_confirmed_damage(tmp_path):
    data, link = setup(tmp_path, "ok")
    s = tmp_path / ".state"
    now = int(time.time())
    (s / "cutcheck.review").write_text(
        f"{now}\taaaaaaaaaaaa\t{link}\t/t/a\n{now}\tbbbbbbbbbbbb\t{link}\t/t/b\n{now}\tcccccccccccc\t{link}\t/t/c\tbreaks\n")
    (s / "cutcheck.verify").write_text(f"bbbbbbbbbbbb\tdamaged\t{now}\tzeros\n")
    (s / "cutcheck.suspect").write_text(f"{now}\t{link}\n")
    run(tmp_path, data, "cut_upgrade; cut_upgrade")
    ids = [r.split("\t")[1] for r in state(tmp_path, "cutcheck.review").splitlines()]
    assert ids == ["bbbbbbbbbbbb", "cccccccccccc"]
    assert not (s / "cutcheck.suspect").exists()


def test_old_failed_grabs_are_dated_then_dropped_after_90_days(tmp_path):
    data, link = setup(tmp_path, "ok")
    old = int(time.time()) - 91 * 86400
    (tmp_path / ".state" / "cutcheck.failed").write_text(f"sonarr 12\nradarr 7 {old}\n")
    run(tmp_path, data, "cut_housekeeping")
    rows = state(tmp_path, "cutcheck.failed").split()
    assert rows[:2] == ["sonarr", "12"] and len(rows) == 3

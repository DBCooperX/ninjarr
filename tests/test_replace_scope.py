"""lib/cutcheck.sh cut_replace_scope: a viewer replaces one episode, its season or the whole series."""
import subprocess
from pathlib import Path

LIB = Path(__file__).resolve().parent.parent / "lib"

# a fake Sonarr: series 7, season 1 = E01+E02 from one pack (grab 50), E03 from grab 51; season 2 = E01 (grab 60)
FAKE = r'''
arr_use() { BASE=http://sonarr/api/v3; API_KEY=k; }
api() {
  local m=$1 u=$2
  echo "$m ${u#http://sonarr/api/v3} ${3:-}" >>"$CALLS"
  case "$m $u" in
    "GET $BASE/series") echo '[{"id":7,"path":"/library/tv/Show"}]' ;;
    "GET $BASE/episodefile?seriesId=7") echo '[
      {"id":1,"seasonNumber":1,"path":"/library/tv/Show/Season 1/e01.mkv"},
      {"id":2,"seasonNumber":1,"path":"/library/tv/Show/Season 1/e02.mkv"},
      {"id":3,"seasonNumber":1,"path":"/library/tv/Show/Season 1/e03.mkv"},
      {"id":4,"seasonNumber":2,"path":"/library/tv/Show/Season 2/e01.mkv"}]' ;;
    "GET $BASE/episode?seriesId=7") echo '[{"id":11,"episodeFileId":1},{"id":12,"episodeFileId":2},{"id":13,"episodeFileId":3},{"id":21,"episodeFileId":4}]' ;;
    "GET $BASE/history/series?seriesId=7") echo '[
      {"eventType":"grabbed","id":50,"downloadId":"A","sourceTitle":"Show.S01.PACK","episodeId":11,"date":"2026-12-01"},
      {"eventType":"grabbed","id":50,"downloadId":"A","sourceTitle":"Show.S01.PACK","episodeId":12,"date":"2026-12-01"},
      {"eventType":"grabbed","id":51,"downloadId":"B","sourceTitle":"Show.S01E03","episodeId":13,"date":"2026-12-02"},
      {"eventType":"grabbed","id":60,"downloadId":"C","sourceTitle":"Show.S02E01","episodeId":21,"date":"2026-12-03"},
      {"eventType":"downloadFolderImported","downloadId":"A","data":{"importedPath":"/library/tv/Show/Season 1/e01.mkv"},"date":"2026-12-01"},
      {"eventType":"downloadFolderImported","downloadId":"A","data":{"importedPath":"/library/tv/Show/Season 1/e02.mkv"},"date":"2026-12-01"},
      {"eventType":"downloadFolderImported","downloadId":"B","data":{"importedPath":"/library/tv/Show/Season 1/e03.mkv"},"date":"2026-12-02"},
      {"eventType":"downloadFolderImported","downloadId":"C","data":{"importedPath":"/library/tv/Show/Season 2/e01.mkv"},"date":"2026-12-03"}]' ;;
    *) echo '{}' ;;
  esac
}
'''


def run(tmp, scope):
    data = tmp / "data"
    for s, e in (("Season 1", "e01"), ("Season 1", "e02"), ("Season 1", "e03"), ("Season 2", "e01")):
        d = data / "library" / "tv" / "Show" / s
        d.mkdir(parents=True, exist_ok=True)
        if not (d / f"{e}.mkv").is_symlink():
            (d / f"{e}.mkv").symlink_to("/nowhere")
    (tmp / ".state").mkdir(exist_ok=True)
    calls = tmp / "calls"
    calls.write_text("")
    script = f'''. "{LIB}/cutcheck.sh"; . "{LIB}/arr.sh"
{FAKE}
ROOT="{tmp}"; NINJARR_DATA="{data}"; CALLS="{calls}"
cut_replace_scope "{data}/library/tv/Show/Season 1/e02.mkv" {scope}'''
    out = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True).stdout
    return out.splitlines(), calls.read_text().splitlines()


def test_season_blocklists_each_release_once_and_searches_the_season(tmp_path):
    out, calls = run(tmp_path, "season")
    assert [l.split("\t")[0] for l in out] == ["replaced"] * 3
    assert sorted(c for c in calls if c.startswith("POST /history/failed")) == ["POST /history/failed/50 ", "POST /history/failed/51 "]
    assert sorted(c for c in calls if c.startswith("DELETE")) == ["DELETE /episodefile/1 ", "DELETE /episodefile/2 ", "DELETE /episodefile/3 "]
    searches = [c for c in calls if c.startswith("POST /command")]
    assert searches == ['POST /command {"name":"SeasonSearch","seriesId":7,"seasonNumber":1}']


def test_series_takes_every_season(tmp_path):
    out, calls = run(tmp_path, "series")
    assert len(out) == 4
    assert "POST /history/failed/60 " in calls
    assert [c for c in calls if c.startswith("POST /command")] == ['POST /command {"name":"SeriesSearch","seriesId":7}']


def test_episode_alone(tmp_path):
    out, calls = run(tmp_path, "episode")
    assert len(out) == 1 and out[0].startswith("replaced\tShow.S01.PACK\tsonarr\t")
    assert [c for c in calls if c.startswith("DELETE")] == ["DELETE /episodefile/2 "]
    assert [c for c in calls if c.startswith("POST /command")] == ['POST /command {"name":"EpisodeSearch","episodeIds":[12]}']

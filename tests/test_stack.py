import time

import stack


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def raw(now, **over):
    r = {"window": "7d", "hours": 168, "now": now, "requests": [], "sonarr_history": [], "radarr_history": [],
         "activity": [], "played_items": [], "aio_stats": {}, "aio_grabs": [], "indexer_hosts": {}, "language": "",
         "livetv": None, "library": {"files": [], "series": 0, "movies": 0, "checked": False,
                                     "missing": {"episodes": 0, "movies": 0, "episode_titles": [], "movie_titles": []}}}
    r.update(over)
    return r


def libfile(app, title, **more):
    return {"app": app, "title": title, "slug": title.lower().replace(" ", "-"), "owner": 1, "in_lang": True, "score": 0, "cutoff": 0, "resolution": 2160} | more


def test_a_request_that_became_watchable_and_was_watched():
    now = time.time()
    req = {"type": "movie", "createdAt": iso(now - 7200), "_title": "Sample Film",
           "media": {"tmdbId": 11, "status": 5, "mediaAddedAt": iso(now - 3600)}}
    out = stack.compute_stack(raw(now, requests=[req],
                                  activity=[{"Type": "VideoPlayback", "ItemId": "1"}],
                                  played_items=[{"Id": "1", "ProviderIds": {"Tmdb": "11"}}]))
    f = out["flow"]
    assert (f["requested"], f["available"], f["watched"], f["minutes_to_play_median"]) == (1, 1, 1, 60)


def test_a_request_waiting_for_approval_is_listed_as_stuck():
    now = time.time()
    req = {"type": "tv", "createdAt": iso(now - 5 * 3600), "_title": "Sample Show",
           "media": {"tmdbId": 22, "status": 2}, "requestedBy": {"displayName": "guest"}}
    stuck = stack.compute_stack(raw(now, requests=[req]))["flow"]["stuck"]
    assert stuck == [{"title": "Sample Show", "age_h": 5, "by": "guest", "link": {"port": 5055, "path": "/tv/22", "app": "Seerr"}}]


def test_a_failed_release_that_came_back_counts_as_healed():
    now = time.time()
    grab = {"eventType": "grabbed", "downloadId": "d1", "episodeId": 5, "date": iso(now - 7200), "data": {"indexer": "Example (Prowlarr)"}}
    fail = {"eventType": "downloadFailed", "downloadId": "d1", "episodeId": 5, "date": iso(now - 7000)}
    back = {"eventType": "downloadFolderImported", "downloadId": "d2", "episodeId": 5, "date": iso(now - 3600)}
    out = stack.compute_stack(raw(now, sonarr_history=[grab, fail, back]))
    assert out["healing"] == {"failed": 1, "replaced": 1, "waiting_count": 0, "waiting": []}
    assert out["indexers"][0]["indexer"] == "Example (Prowlarr)" and out["indexers"][0]["failed"] == 1


def test_a_season_pack_marked_failed_counts_once_and_only_missing_episodes_wait():
    # ninjarr replaced one bad episode of an imported pack: Sonarr logs the failure for every episode,
    # but only E02's file was deleted, and nothing has come back for it yet
    now = time.time()
    show = {"title": "Sample Show", "titleSlug": "sample-show"}
    fails = [{"eventType": "downloadFailed", "downloadId": "p1", "episodeId": n, "date": iso(now - 3600), "series": show,
              "episode": {"seasonNumber": 1, "episodeNumber": n, "hasFile": n != 2}} for n in (1, 2, 3)]
    single = {"eventType": "downloadFailed", "downloadId": "s1", "episodeId": 9, "date": iso(now - 3600), "series": show,
              "episode": {"seasonNumber": 1, "episodeNumber": 9, "hasFile": False}}
    film = {"eventType": "downloadFailed", "downloadId": "m1", "movieId": 4, "date": iso(now - 3600),
            "movie": {"title": "Sample Film", "titleSlug": "sample-film-4", "hasFile": True}}
    h = stack.compute_stack(raw(now, sonarr_history=fails + [single], radarr_history=[film]))["healing"]
    assert (h["failed"], h["replaced"], h["waiting_count"]) == (3, 1, 2)
    assert [w["title"] for w in h["waiting"]] == ["Sample Show (2 episodes)"]


def test_a_film_with_a_file_is_not_missing_though_radarr_history_leaves_hasfile_out():
    # Radarr's /history/since names the movie without hasFile: a wrong release (an anime episode
    # filed as the film) was marked failed after the right copy had already been imported
    now = time.time()
    film = {"eventType": "downloadFailed", "downloadId": "m1", "movieId": 103, "date": iso(now - 3600),
            "movie": {"title": "Sample Film", "titleSlug": "sample-film-103"}}
    gone = dict(film, downloadId="m2", movieId=104, movie={"title": "Other Film", "titleSlug": "other-film-104"})
    lib = raw(now)["library"] | {"files": [libfile("radarr", "Sample Film", owner=103)]}
    h = stack.compute_stack(raw(now, radarr_history=[film, gone], library=lib))["healing"]
    assert (h["failed"], h["replaced"], h["waiting_count"]) == (2, 1, 1)
    assert [w["title"] for w in h["waiting"]] == ["Other Film"]


def test_broken_files_are_listed_by_title_with_the_gone_ones_first():
    now = time.time()
    shows = [libfile("sonarr", "Sample Show", ep=f"S01E{n:02d}", usenet="degraded") for n in (1, 2, 3)]
    lib = raw(now)["library"] | {"checked": True, "files": shows + [libfile("sonarr", "Other Show", ep="S02E04", usenet="failed"), libfile("radarr", "Sample Film")]}
    p = stack.compute_stack(raw(now, library=lib))["library"]["plays"]
    assert (p["files"], p["dead"], p["degraded"], p["more"]) == (5, 1, 3, 0)
    assert [(x["title"], x["dead"]) for x in p["items"]] == [("Other Show S02E04", True), ("Sample Show (3 episodes)", False)]


def test_titles_without_the_language_name_a_single_episode_and_count_several():
    now = time.time()
    other = [libfile("sonarr", "Sample Show", ep=f"S01E{n:02d}", in_lang=False) for n in (1, 2)] + [libfile("sonarr", "Other Show", ep="S02E04", in_lang=False)]
    lib = raw(now)["library"] | {"files": other + [libfile("radarr", "Sample Film", in_lang=False), libfile("radarr", "Good Film")]}
    got = stack.compute_stack(raw(now, library=lib, language="German"))["library"]
    assert (got["language"]["pct"], got["language"]["other"]) == (20, 4)
    assert [(t["title"], t["n"], t["unit"]) for t in got["language"]["titles"]] == [
        ("Sample Show", 2, "episode"), ("Other Show S02E04", 1, None), ("Sample Film", 1, None)]
    assert got["plays"] is None             # AIOStreams didn't answer: unknown, not "all fine"


def test_completeness_goes_to_the_indexer_a_release_was_grabbed_from():
    now = time.time()
    grab = lambda did, title, ix: {"eventType": "grabbed", "downloadId": did, "sourceTitle": title, "date": iso(now - 60), "data": {"indexer": ix}}
    aio = [{"nzo": "a", "name": "x", "status": "available", "indexer": None, "added": now}, {"nzo": "", "name": "Some.Film.2001.nzb", "status": "failed", "indexer": None, "added": now}]
    rows = stack.compute_stack(raw(now, sonarr_history=[grab("a", "x", "One (Prowlarr)"), grab("b", "Some Film 2001", "One (Prowlarr)"), grab("c", "y", "Two")], aio_grabs=aio))["indexers"]
    assert [(r["indexer"], r["grabs"], r["complete_pct"], r["dead_on_arrival"]) for r in rows] == [("One (Prowlarr)", 2, 50, 1), ("Two", 1, None, None)]

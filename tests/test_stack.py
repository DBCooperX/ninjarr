import time

import stack


def iso(t):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))


def raw(now, **over):
    r = {"window": "7d", "hours": 168, "now": now, "requests": [], "sonarr_history": [], "radarr_history": [],
         "activity": [], "played_items": [], "aio_stats": {}, "aio_grabs": [], "indexer_hosts": {}, "language": "",
         "livetv": None, "library": {"files": [], "series": 0, "movies": 0, "plays": None,
                                     "missing": {"episodes": 0, "movies": 0, "episode_titles": [], "movie_titles": []}}}
    r.update(over)
    return r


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
    assert stuck == [{"title": "Sample Show", "age_h": 5, "by": "guest", "status": "waiting for approval",
                      "link": {"port": 5055, "path": "/tv/22", "app": "Seerr"}}]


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
    lib = raw(now)["library"] | {"files": [{"app": "radarr", "owner": 103, "title": "Sample Film", "formats": [], "in_lang": True, "lang_by": "",
                                               "slug": "sample-film-103", "id": 1, "from": "", "score": 0, "cutoff": 0,
                                               "release": "", "resolution": 1080}]}
    h = stack.compute_stack(raw(now, radarr_history=[film, gone], library=lib))["healing"]
    assert (h["failed"], h["replaced"], h["waiting_count"]) == (2, 1, 1)
    assert [w["title"] for w in h["waiting"]] == ["Other Film"]

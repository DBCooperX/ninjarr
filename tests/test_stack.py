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

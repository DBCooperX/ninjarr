"""dojo/library.py: reading Sonarr's and Radarr's files, and asking them for better ones."""
import library
import pytest


def test_a_language_is_found_by_the_tracks_first_then_by_the_name():
    tracks = lambda x: {"mediaInfo": {"audioLanguages": x}}
    assert library.has_language(tracks("eng/ger"), "German") and library.has_language(tracks("German"), "German")
    assert not library.has_language(tracks("eng"), "German") and not library.has_language({}, "German") and not library.has_language(tracks(""), "German")
    assert library.has_language({**tracks("und"), "languages": [{"name": "German"}]}, "German")
    assert library.has_language({"customFormats": [{"name": "German Audio"}]}, "German")
    assert not library.has_language(tracks("ger"), "")


def test_a_file_the_host_noted_is_named():
    f = library.library_file
    assert f("/opt/x/library/tv/Low Tide/Season 01/low.tide.s01e02.mkv") == {"app": "sonarr", "file": "low.tide.s01e02.mkv", "title": "Low Tide S01E02"}
    assert f("/library/movies/Orbit Nine (2031)/on.mkv") == {"app": "radarr", "file": "on.mkv", "title": "Orbit Nine (2031)"}


@pytest.fixture
def asked(monkeypatch):
    out = []
    monkeypatch.setattr(library, "call", lambda app, path, env, method="GET", **kw: out.append((app, kw["json"])))
    files = [{"app": "sonarr", "owner": n % 30 + 1, "in_lang": n >= 30, "codec": "", "range": ""} for n in range(60)] \
        + [{"app": "radarr", "owner": n, "in_lang": True, "codec": "AV1" if n == 7 else "", "range": ""} for n in range(9)]
    monkeypatch.setattr(library, "the_library", lambda env: {"files": files})
    return out


def test_searches_go_out_25_titles_at_a_time(asked):
    assert library.find_language("sonarr", {}) == (True, "Sonarr is looking for a release in your language of 25 series (5 more next time).")
    assert [c for _, c in asked] == [{"name": "SeriesSearch", "seriesId": n} for n in range(1, 26)]


def test_movies_are_asked_for_in_one_go_and_nothing_means_nothing(asked):
    assert library.find_better("radarr", {}) == (True, "Radarr is looking for better versions of 1 movie.")
    assert asked == [("radarr", {"name": "MoviesSearch", "movieIds": [7]})]
    assert library.find_language("radarr", {}) == (True, "Everything is already in your language.") and len(asked) == 1


def test_aiostreams_verdict_goes_by_the_link_before_the_name(monkeypatch):
    answers = {"degraded": [{"nzbHash": "h1", "nzoId": "n1", "name": "Same.Name"}], "failed": []}
    monkeypatch.setattr(library, "aio_library", lambda env, statuses, **kw: answers[statuses[0]])
    files = [{"from": "h1", "release": "x"}, {"from": "h2", "release": "Same.Name"}, {"from": None, "release": "Same.Name"}]
    assert library.add_verdicts(files, {}) is True
    assert [f.get("usenet") for f in files] == ["degraded", None, "degraded"]
    answers["failed"] = None
    assert library.add_verdicts(files, {}) is False

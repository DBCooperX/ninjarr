"""Titles by any name (dojo/titles.py)."""
import titles

SERIES = [{"id": 7, "title": "The Lord of the Rings: The Rings of Power", "titleSlug": "rings-of-power", "tvdbId": 367506, "year": 2022,
           "alternateTitles": [{"title": "Der Herr der Ringe: Die Ringe der Macht"}], "statistics": {"episodeFileCount": 8}},
          {"id": 8, "title": "Marvel's Agents of S.H.I.E.L.D.", "titleSlug": "shield", "tvdbId": 1, "year": 2013},
          {"id": 9, "title": "Die Brücke", "titleSlug": "die-bruecke", "tvdbId": 2, "year": 2011},
          {"id": 10, "title": "Sample Office (2019)", "titleSlug": "sample-office", "tvdbId": 3, "year": 2019}]
MOVIES = [{"id": 1, "title": "Some Film", "titleSlug": "11", "tmdbId": 11, "year": 1999, "hasFile": True},
          {"id": 2, "title": "Some Film", "titleSlug": "12", "tmdbId": 12, "year": 2001, "hasFile": False}]
IDX = titles.index(SERIES, MOVIES)


def found(name):
    r = titles.find(name, IDX)
    return (r["app"], r["id"]) if r else None


def test_find_by_whatever_an_app_calls_it():
    for name, want in {
        "Some Film (2001)": ("radarr", 2), "Some.Film.1999.German.1080p.WEB-GRP": ("radarr", 1), "Some Film": ("radarr", 1),
        "/x/library/movies/Some Film (2001)/Some Film (2001) 1080p.mkv": ("radarr", 2),
        "Marvels Agents of SHIELD": ("sonarr", 8), "Marvels.Agents.of.SHIELD.S02E04.1080p": ("sonarr", 8),
        "The Lord of the Rings - The Rings of Power - S03E03 - Name.mkv": ("sonarr", 7),
        "Der.Herr.der.Ringe.Die.Ringe.der.Macht.S01.German.2160p-GRP": ("sonarr", 7),
        "Die Bruecke S01E02 · Name": ("sonarr", 9), "Sample.Office.2019.S01E01.1080p": ("sonarr", 10), "Sample Office (2019)": ("sonarr", 10),
        "Something Else": None, "": None, "Some Film (1980)": None}.items():
        assert found(name) == want, name


GROUPS = [{"grp": "Der Herr der Ringe: Die Ringe der Macht", "via": "usenet", "kind": "episode", "last": 500, "art": "a1"},
          {"grp": "Some Film (1999)", "via": "usenet", "kind": "movie", "last": 400, "art": "a2"},
          {"grp": "Film Channel", "via": "livetv", "kind": "channel", "last": 300, "art": None},
          {"grp": "Gone Show", "via": "usenet", "kind": "episode", "last": 200, "art": "a3"}]


def test_filed_under_the_name_it_is_watched_as():
    ring = titles.find("The Lord of the Rings: The Rings of Power", IDX)
    assert titles.watched_as(ring["norms"], False, GROUPS)["grp"] == "Der Herr der Ringe: Die Ringe der Macht"
    assert titles.watched_as(ring["norms"], True, GROUPS) is None
    assert titles.filed_as(titles.find("Some Film (2001)", IDX)) == "Some Film (2001)"


def test_search():
    def names(q):
        return [(x["grp"], x["kind"]) for x in titles.search(q, IDX, GROUPS)]
    assert names("rings") == [("Der Herr der Ringe: Die Ringe der Macht", "Series")] == names("ringe macht")
    assert names("film") == [("Film Channel", "Live TV"), ("Some Film (1999)", "Movie"), ("Some Film (2001)", "Movie")]
    assert names("shield") == [("Marvel's Agents of S.H.I.E.L.D.", "Series")] and names("bruecke") == names("brücke") == [("Die Brücke", "Series")]
    assert names("gone") == [("Gone Show", "Series")]
    assert names("zzz") == [] == names("  ") and len(titles.search("s", IDX, GROUPS, limit=2)) == 2
    top = titles.search("some film", IDX, GROUPS)
    assert [x["have"] for x in top] == [True, False] and top[0]["art"] == "a2"

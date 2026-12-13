"""A title's story across the apps (dojo/story.py)."""
from story import belongs, build_story, find_item, norm, split_year


def ts(s):
    return {"a": 100, "b": 200, "c": 300, "d": 400}.get(s, 0)


def test_find_item_matches_marks_and_year():
    items = [{"id": 1, "title": "Some Film", "year": 1999}, {"id": 2, "title": "Some Film", "year": 2001}]
    assert find_item(items, "Some Film (2001)")["id"] == 2
    assert find_item([{"id": 3, "title": "Marvel's Agents of S.H.I.E.L.D."}], "Marvels Agents of SHIELD")["id"] == 3
    assert find_item(items, "Other") is None
    assert split_year("Show") == ("Show", None) and norm("A.B c!") == "abc"


def test_story_orders_and_labels_events():
    arr = [{"eventType": "grabbed", "date": "b", "sourceTitle": "Show.S02E04.1080p", "episode": {"seasonNumber": 2, "episodeNumber": 4}, "data": {"indexer": "one"}},
           {"eventType": "episodeFileImported", "date": "c", "sourceTitle": "Show.S02E04.1080p", "episode": {"seasonNumber": 2, "episodeNumber": 4}},
           {"eventType": "somethingElse", "date": "c"}]
    reqs = [{"createdAt": "a", "requestedBy": {"displayName": "guest"}}]
    cut = [{"at": 500, "state": "replaced", "by": "playback", "file": "Show S02E04.mkv", "app": "sonarr"}]
    reps = [{"at": 450, "name": "guest", "kind": "wrong", "title": "Show S02E04", "note": "this is 5", "status": "replaced", "by_admin": True, "replaced_at": 460}]
    plays = [{"started": 420, "user": "guest", "kind": "episode", "season": 2, "episode": 4, "watched": 180, "runtime": 3000, "position": 200, "device": "Phone"},
             {"started": 600, "user": "guest", "kind": "episode", "season": 2, "episode": 4, "watched": 3000, "runtime": 3000, "position": 2950}]
    st = build_story("Show", "episode", arr, reqs, cut, reps, plays, ts)
    whats = [e["what"] for e in st["events"]]
    assert whats == ["Requested by guest", "Release picked", "In the library", "guest watched 3 min",
                     "guest reported: wrong movie or episode", "You pressed Replace", "Found damaged and replaced", "guest watched it to the end"]
    assert st["events"][1]["ep"] == "S02E04" and "from one" in st["events"][1]["sub"]
    assert st["events"][5]["tone"] == "you" and st["events"][-1]["tone"] == "good" and st["earlier"] == 0


def test_story_keeps_the_newest():
    plays = [{"started": t, "user": "u", "kind": "movie", "watched": 60} for t in range(1, 51)]
    st = build_story("Film (2001)", "movie", [], [], [], [], plays, ts, limit=40)
    assert len(st["events"]) == 40 and st["earlier"] == 10 and st["events"][0]["t"] == 11


def test_find_item_by_another_name_or_by_emby_ids():
    sonarr = [{"id": 7, "title": "The Lord of the Rings: The Rings of Power", "tvdbId": 367506, "alternateTitles": [{"title": "LOTR Rings of Power"}]}]
    emby = [{"Name": "Der Herr der Ringe: Die Ringe der Macht", "ProviderIds": {"Tvdb": "367506"}}]
    assert find_item(sonarr, "LOTR Rings of Power")["id"] == 7
    assert find_item(sonarr, "Der Herr der Ringe: Die Ringe der Macht") is None
    assert find_item(sonarr, "Der Herr der Ringe: Die Ringe der Macht", emby)["id"] == 7
    assert find_item([{"id": 1, "title": "Die Brücke"}], "Die Bruecke")["id"] == 1


def test_checks_and_reports_belong_to_a_title_by_any_of_its_names():
    keys = {norm("Der Herr der Ringe: Die Ringe der Macht"), norm("The Lord of the Rings: The Rings of Power")}
    assert belongs("der herr der ringe die ringe der macht S03", keys)
    assert belongs("/opt/x/library/tv/The Lord of the Rings - The Rings of Power/Season 3/The Lord of the Rings - The Rings of Power - S03E03.mkv", keys)
    assert not belongs("The Lord of the Rings The Two Towers (2002)", keys) and not belongs("", keys)

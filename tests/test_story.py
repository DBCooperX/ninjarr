"""A title's story across the apps (dojo/story.py)."""
from story import belongs, build_story, ep_span, norm, split_year


def ts(s):
    return {"a": 100, "b": 200, "c": 300, "d": 400}.get(s, 0)


def test_names_compare_without_marks():
    assert split_year("Show") == ("Show", None) and split_year("Some Film (2001)") == ("Some Film", 2001)
    assert norm("A.B c!") == "abc" and norm("Die Brücke") == norm("Die.Bruecke")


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


def play(t, user="u", ep=None, **kw):
    return {"started": t, "user": user, "kind": "episode" if ep else "movie", "season": 1 if ep else None, "episode": ep, "watched": 60, **kw}


def test_plays_in_a_row_are_one_line():
    plays = [play(100 + t, f"u{t % 5}") for t in range(50)]
    st = build_story("Film (2001)", "movie", [], [], [], [], plays, ts)
    assert [e["what"] for e in st["events"]] == ["Watched 50 times by 5 people"] and st["earlier"] == 0
    e = st["events"][0]
    assert (e["since"], e["t"], e["sub"]) == (100, 149, "u0, u1, u2, u3 and 1 more")
    one = build_story("Show", "episode", [], [], [], [], [play(100, ep=1), play(200, ep=3)], ts)["events"]
    assert one[0]["what"] == "u watched 2 times" and one[0]["ep"] == "S01E01–E03"


def test_the_play_before_a_report_keeps_its_own_line():
    plays = [play(100, "a"), play(200, "b"), play(300, "guest")]
    reps = [{"at": 310, "name": "guest", "kind": "stops", "title": "Film", "status": "done"}]
    whats = [e["what"] for e in build_story("Film (2001)", "movie", [], [], [], reps, plays, ts)["events"]]
    assert whats == ["Watched 2 times by 2 people", "guest watched 1 min", "guest reported: it stops or hangs"]


def test_a_season_pack_is_one_line_and_what_matters_is_never_cut():
    when = lambda s: int(s)
    pack = [{"eventType": "grabbed", "date": str(1000 + n), "sourceTitle": "Show.S01.1080p", "episode": {"seasonNumber": 1, "episodeNumber": n}} for n in range(1, 11)]
    singles = [{"eventType": "grabbed", "date": str(100000 + n * 100000), "sourceTitle": f"Show.S02E{n:02d}", "episode": {"seasonNumber": 2, "episodeNumber": n}} for n in range(1, 61)]
    reqs = [{"createdAt": "5", "requestedBy": {"displayName": "guest"}}]
    st = build_story("Show", "episode", pack, reqs, [], [], [], when)
    assert [(e["what"], e["ep"]) for e in st["events"]] == [("Requested by guest", ""), ("Release picked", "S01E01–E10")]
    st = build_story("Show", "episode", pack + singles, reqs, [], [], [], when, limit=40)
    assert st["events"][0]["what"] == "Requested by guest" and len(st["events"]) == 41 and st["earlier"] == 21
    assert ep_span(["S01E02", "S03E01"]) == "S01–S03" and ep_span(["", ""]) == ""


def test_checks_and_reports_belong_to_a_title_by_any_of_its_names():
    keys = {norm("Der Herr der Ringe: Die Ringe der Macht"), norm("The Lord of the Rings: The Rings of Power")}
    assert belongs("der herr der ringe die ringe der macht S03", keys)
    assert belongs("/opt/x/library/tv/The Lord of the Rings - The Rings of Power/Season 3/The Lord of the Rings - The Rings of Power - S03E03.mkv", keys)
    assert not belongs("The Lord of the Rings The Two Towers (2002)", keys) and not belongs("", keys)

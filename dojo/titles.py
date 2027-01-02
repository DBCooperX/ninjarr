"""Titles by any name. Every app calls a title something else: Sonarr and Radarr by its English name, Emby
perhaps by its German one, a release by dots and a year, a library file by its episode. This finds the title
behind any of them, and searches everything Sonarr, Radarr and the watch history know.

Pure functions (testable on their own); titlepage.py collects what they read."""
import re

from story import UMLAUTS, ids, names, norm, split_year

EPISODE = re.compile(r"^(.+?)[ ._-]+S\d{1,2}(?:E\d{1,4})?(?=[ ._-]|E\d|$)", re.I)
YEAR = re.compile(r"^(.+?)[ ._-]+[(\[]?((?:19|20)\d{2})[)\]]?(?=[ ._-]|$)")


def index(series, movies):
    """One short record per series and movie: which app has it, under which names and ids, and whether
    any of it is in the library."""
    out = []
    for app, items in (("sonarr", series), ("radarr", movies)):
        for x in items or []:
            if not x.get("title"):
                continue
            have = x.get("hasFile") if app == "radarr" else (x.get("statistics") or {}).get("episodeFileCount")
            out.append({"app": app, "id": x.get("id"), "title": x["title"], "year": x.get("year") or None, "slug": x.get("titleSlug"),
                        "names": names(x), "norms": {norm(n) for n in names(x)} - {""}, "ids": ids(x), "have": bool(have)})
    return out


def filed_as(rec):
    """The name Dojo files it under: "Some Film (2001)" for a movie, the plain name for a series."""
    return f"{rec['title']} ({rec['year']})" if rec["app"] == "radarr" and rec["year"] else rec["title"]


def _near(a, b):
    """Two apps may put a film a year apart; a remake is further away than that."""
    return not a or not b or abs(a - b) <= 1


def _named(idx, app, name, year=None):
    want = norm(name)
    return next((r for r in idx if r["app"] == app and want and want in r["norms"] and _near(r["year"], year)), None)


def find(name, idx):
    """The record NAME stands for: a title, "Show S01E02 · Name", a library file or a release. None when
    neither Sonarr nor Radarr knows it."""
    raw = (name or "").rsplit("/", 1)[-1].strip()
    ep = EPISODE.match(raw)
    if ep:
        head, year = split_year(ep[1])
        dated = YEAR.match(ep[1])         # "Show.2019.S01E02": the year may be part of the name or not
        return _named(idx, "sonarr", ep[1]) or _named(idx, "sonarr", head, year) or (_named(idx, "sonarr", dated[1], int(dated[2])) if dated else None)
    head, year = split_year(raw)
    if year:
        return _named(idx, "radarr", head, year) or _named(idx, "sonarr", raw) or _named(idx, "sonarr", head, year)
    dated = YEAR.match(raw)
    return (_named(idx, "sonarr", raw) or _named(idx, "radarr", raw)
            or (_named(idx, "radarr", dated[1], int(dated[2])) if dated else None))


def watched_as(known, movie, groups, year=None):
    """The entry of GROUPS (history.groups()) a title is watched under, given KNOWN, the norm()ed names it goes by."""
    for g in groups:
        name, y = split_year(g["grp"])
        if g["via"] != "livetv" and (g["kind"] == "movie") == movie and norm(name) in known and (not movie or _near(y, year)):
            return g
    return None


def _words(t):
    return " " + " ".join(re.findall(r"[a-z0-9]+", t.lower().translate(UMLAUTS)))


def _rank(q, ts):
    """How well Q fits the best of the names TS: 0 starts with it, 1 has it as a phrase, 2 has every word, None not at all."""
    want, words = _words(q), _words(q).split()
    best = None
    for t in ts:
        w = _words(t)
        r = 0 if w.startswith(want) else 1 if want in w or (len(norm(q)) > 2 and norm(q) in norm(t)) else 2 if words and all(" " + x in w for x in words) else None
        if r is not None and (best is None or r < best):
            best = r
    return best


def search(q, idx, groups, limit=12):
    """Titles that fit Q, the best first: {grp, via, kind (Series | Movie | Live TV), title, year, have, art, last}.
    What Sonarr and Radarr know, plus what's only in the watch history (a channel, something removed since)."""
    if not norm(q):
        return []
    out, taken = [], set()
    by_name = {}
    for g in groups:
        by_name.setdefault(norm(split_year(g["grp"])[0]), []).append(g)
    for rec in idx:
        movie = rec["app"] == "radarr"
        g = watched_as(rec["norms"], movie, [g for n in rec["norms"] for g in by_name.get(n, ())], rec["year"])
        r = _rank(q, rec["names"] + ([split_year(g["grp"])[0]] if g else []))
        if g:
            taken.add(g["grp"])
        if r is not None:
            out.append((r, {"grp": g["grp"] if g else filed_as(rec), "via": "", "kind": "Movie" if movie else "Series", "title": rec["title"],
                            "year": rec["year"], "have": rec["have"], "art": g["art"] if g else None, "last": g["last"] if g else None}))
    for g in groups:
        r = None if g["grp"] in taken else _rank(q, [split_year(g["grp"])[0]])
        if r is not None:
            name, year = split_year(g["grp"])
            out.append((r, {"grp": g["grp"], "via": g["via"] if g["via"] == "livetv" else "", "title": name, "year": year, "have": None, "art": g["art"], "last": g["last"],
                            "kind": "Live TV" if g["via"] == "livetv" else "Movie" if g["kind"] == "movie" else "Series"}))
    out.sort(key=lambda x: (x[0], -(x[1]["last"] or 0), x[1]["title"].lower()))
    return [x for _, x in out[:limit]]

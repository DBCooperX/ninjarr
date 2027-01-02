"""The Library page's numbers: pure arithmetic over what collect_stack() (library.py) gathered from
the apps (Seerr's requests, Sonarr's and Radarr's history, Emby's plays, AIOStreams' checks), joined
up across them. Nothing in here talks to an app, so tests can feed it made-up data."""
import re
import time
from collections import Counter
from datetime import datetime

import history
from common import plural


def ts(s):
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return 0


def is_play(a):
    t = (a.get("Type") or "").lower()
    return "playback" in t and "stop" not in t


def pct(n, d):
    return round(100 * n / d) if d else None


def median(xs):
    xs = sorted(xs)
    if not xs:
        return None
    m = len(xs) // 2
    return xs[m] if len(xs) % 2 else (xs[m - 1] + xs[m]) / 2


def _core(name):
    """"example" from "Example.io", "api.example.io" or "Example (Prowlarr)"."""
    n = re.sub(r"\s*\(prowlarr\)$", "", (name or "").lower().strip())
    n = re.sub(r"^https?://", "", n).split("/")[0].split(":")[0]
    labels = [x for x in n.split(".") if x]
    if len(labels) >= 2 and re.fullmatch(r"[a-z0-9-]+", labels[-1]):
        n = labels[-2]           # the name in front of the top-level domain
    return re.sub(r"[^a-z0-9]", "", n)


def prowlarr_name(name):
    """Sonarr and Radarr call an indexer "Example (Prowlarr)"."""
    return re.sub(r"\s*\(Prowlarr\)$", "", name or "")


def aio_indexer(name, aio_rows, hosts):
    """AIOStreams' completeness numbers for a Sonarr/Radarr indexer. AIOStreams names an indexer
    by the host its NZB came from (e.g. api.example.io), Sonarr/Radarr by the name in Prowlarr,
    so match through Prowlarr's address for that indexer, else by the name itself."""
    clean = prowlarr_name(name)
    keys = {_core(clean)} | {_core(h) for h in hosts.get(clean.lower(), [])}
    keys.discard("")
    hit = [a for a in aio_rows if _core(a.get("indexer")) in keys
           or (a.get("indexer") or "").lower() == clean.lower()]
    if not hit:
        return None
    ok = sum(a.get("ok") or 0 for a in hit)
    # grabs AIOStreams could check: whole, partly missing, or gone (not ones it couldn't fetch)
    checked = ok + sum((a.get("degraded") or 0) + (a.get("failedMissing") or 0) for a in hit)
    return {"ok": ok, "checked": checked, "missing": sum(a.get("failedMissing") or 0 for a in hit)}


# Where a number comes from: a page in the app behind it, opened from Dojo (the glue) to dig in.
APP_PORTS = {"sonarr": (8989, "Sonarr"), "radarr": (7878, "Radarr"), "prowlarr": (9696, "Prowlarr"),
             "seerr": (5055, "Seerr"), "emby": (8096, "Emby"), "aiostreams": (3000, "AIOStreams"),
             "dispatcharr": (9191, "Dispatcharr")}


def src_link(app_, path=""):
    port, label = APP_PORTS[app_]
    return {"port": port, "path": path, "app": label}


def arr_link(app_, slug):
    """A series in Sonarr or a movie in Radarr, by its title slug."""
    if not slug:
        return None
    return src_link(app_, f"/series/{slug}" if app_ == "sonarr" else f"/movie/{slug}")


def stuck_link(r, status):
    """Where to look at a stuck request: Seerr while it waits for approval, else its page in
    Sonarr/Radarr (by the slug Seerr keeps; Radarr's slug is the TMDB id anyway)."""
    m, tv = r.get("media") or {}, r.get("type") == "tv"
    if status == 2:
        return src_link("seerr", f"/{'tv' if tv else 'movie'}/{m['tmdbId']}") if m.get("tmdbId") else None
    if tv and not m.get("externalServiceSlug"):
        return src_link("sonarr", f"/add/new?term=tvdb%3A{m['tvdbId']}") if m.get("tvdbId") else None
    return arr_link("sonarr" if tv else "radarr", m.get("externalServiceSlug") or m.get("tmdbId"))


def compute_stack(raw):
    """The Library page's numbers, from what collect_stack() (library.py) gathered. Pure arithmetic, so it can be tested on its own."""
    events = [("sonarr", h) for h in raw["sonarr_history"]] + [("radarr", h) for h in raw["radarr_history"]]
    grabs, imports, failed = ([(a, h) for a, h in events if h.get("eventType") in kinds] for kinds in (
        ("grabbed",), ("downloadFolderImported", "episodeFileImported", "movieFileImported"), ("downloadFailed", "importFailed")))
    # an app that didn't answer: its share is unknown, not nothing
    silent = set(raw.get("no_answer") or ())
    return {"window": raw["window"],
            "flow": {**request_flow(raw), "grabs": len(grabs), "imports": len(imports), "failed": len(failed)},
            "indexers": indexer_rows(raw, [h for _, h in grabs], [h for _, h in imports], [h for _, h in failed]),
            "aio_releases": None if raw.get("aio_grabs") is None else len(raw["aio_grabs"]),
            "healing": healing(raw, imports, failed),
            "library": library_numbers(raw, silent),
            "livetv": raw.get("livetv"),        # the page says so when live TV isn't reachable
            "no_answer": [APP_PORTS[a][1] for a in sorted(silent) if a in APP_PORTS]}


def request_flow(raw):
    """Requested → ready → watched, how long that took, and the requests that wait for over two hours."""
    now, start = raw["now"], raw["now"] - raw["hours"] * 3600
    reqs = [r for r in raw["requests"] if ts(r.get("createdAt")) >= start]
    media = lambda r: r.get("media") or {}

    items, played = {i.get("Id"): i for i in raw["played_items"]}, set()       # every movie and series played, by its TMDB and TVDB id
    for a in filter(is_play, raw["activity"]):
        it = items.get(a.get("ItemId")) or {}
        ids = (items.get(it.get("SeriesId")) or it).get("ProviderIds") or {}
        played |= {("tv" if it.get("SeriesId") else "movie", str(ids[k])) for k in ("Tmdb", "Tvdb") if ids.get(k)}
    asked = {(r.get("type"), str(media(r).get("tmdbId") or media(r).get("tvdbId") or "")) for r in reqs}

    ready = [r for r in reqs if media(r).get("status") in (4, 5)]
    took = [(added - ts(r["createdAt"])) / 60 for r in ready if (added := ts(media(r).get("mediaAddedAt"))) >= ts(r["createdAt"])]
    stuck = []
    for r in reqs:
        status, age_h = media(r).get("status"), (now - ts(r["createdAt"])) / 3600
        if status in (2, 3) and age_h >= 2:
            stuck.append({"title": r.get("_title") or "?", "age_h": round(age_h), "by": (r.get("requestedBy") or {}).get("displayName", ""),
                          "link": stuck_link(r, status)})
    return {"requested": len(reqs), "available": len(ready), "watched": len(asked & played),
            "minutes_to_play_median": round(median(took)) if took else None,
            "minutes_to_play_worst": round(max(took)) if took else None,
            "stuck": sorted(stuck, key=lambda x: -x["age_h"])[:8]}


def indexer_rows(raw, grabs, imports, failed):
    """What each indexer actually got into the library, and how many of its releases are whole on usenet."""
    indexer_of = lambda h: (h.get("data") or {}).get("indexer") or "unknown"
    from_indexer = {h["downloadId"]: indexer_of(h) for h in grabs if h.get("downloadId")}
    rows = {}
    def count(name, what):
        rows.setdefault(name, {"indexer": name, "grabs": 0, "imported": 0, "failed": 0})[what] += 1
    for h in grabs:
        count(indexer_of(h), "grabs")
    for what, events in (("imported", imports), ("failed", failed)):
        for h in events:
            if h.get("downloadId") in from_indexer:
                count(from_indexer[h["downloadId"]], what)
    checked, stats = aio_verdicts(raw, grabs), (raw["aio_stats"] or {}).get("indexers") or []
    for r in rows.values():
        c = checked.get(prowlarr_name(r["indexer"]).lower()) or aio_indexer(r["indexer"], stats, raw.get("indexer_hosts") or {})
        r.update(complete_pct=pct(c["ok"], c["checked"]) if c else None, dead_on_arrival=c["missing"] if c else None,
                 landed_pct=pct(r["imported"], r["grabs"]))
    return sorted(rows.values(), key=lambda r: -r["grabs"])


def aio_verdicts(raw, grabs):
    """AIOStreams' nightly verdict on the releases grabbed in this window, per indexer (lower case): {ok, checked, missing}.
    Sonarr and Radarr usually upload the NZB themselves (AIOStreams then only knows "local-nzb://…"), so what ties the
    two together is the download id, else the release's name. A link that names its indexer is the fallback."""
    entries, start = raw.get("aio_grabs") or [], raw["now"] - raw["hours"] * 3600
    plain = lambda name: re.sub(r"[^a-z0-9]", "", re.sub(r"\.nzb$", "", (name or "").lower()))
    by_id = {g["nzo"]: g for g in entries if g.get("nzo")}
    by_name = {plain(g["name"]): g for g in entries if g.get("name")}
    out, used = {}, set()
    def add(indexer, g):
        used.add(id(g))
        if indexer and g["status"] in ("available", "degraded", "failed"):
            c = out.setdefault(indexer, {"ok": 0, "checked": 0, "missing": 0})
            c["checked"] += 1
            c["ok"] += g["status"] == "available"
            c["missing"] += g["status"] == "failed"
    for h in grabs:
        indexer = prowlarr_name((h.get("data") or {}).get("indexer")).lower()
        g = by_id.get(h.get("downloadId")) or by_name.get(plain(h.get("sourceTitle")))
        if indexer and g and id(g) not in used:
            add(indexer, g)
    for g in entries:
        if id(g) not in used and g["added"] >= start:
            add(g["indexer"], g)
    return out


def healing(raw, imports, failed):
    """Releases that failed, and whether what they held came back. Sonarr logs one failure per episode of a season pack,
    though only the bad episode's file was deleted (lib/cutcheck.sh), so a release counts once, and only what has no
    file now is still waiting."""
    key = lambda app, h: (app, h.get("episodeId" if app == "sonarr" else "movieId"))
    # Radarr's history leaves hasFile out of the movie it names (Sonarr's episode has it): ask the library
    movies_here = {f.get("owner") for f in raw["library"]["files"] if f.get("app") == "radarr"}
    came_back = {}
    for app, h in imports:
        came_back[key(app, h)] = max(came_back.get(key(app, h), 0), ts(h.get("date")))
    releases, lost = {}, {}         # a release: what it held that's still gone · what's gone: (title, app, slug), which episode
    for app, h in failed:
        gone = releases.setdefault((app, h.get("downloadId") or h.get("sourceTitle") or id(h)), set())
        k, tv = key(app, h), app == "sonarr"
        media = h.get("episode" if tv else "movie") or {}
        if media.get("hasFile") or (not tv and h.get("movieId") in movies_here) or came_back.get(k, 0) > ts(h.get("date")):
            continue
        gone.add(k)
        owner = (h.get("series") or {}) if tv else media
        lost[k] = (owner.get("title", "?"), app, owner.get("titleSlug")), f"S{media.get('seasonNumber', 0):02d}E{media.get('episodeNumber', 0):02d}" if tv else ""
    titles = {}
    for title, episode in lost.values():
        titles.setdefault(title, []).append(episode)
    waiting = [{"title": f"{title} ({len(eps)} episodes)" if len(eps) > 1 else f"{title} {eps[0]}".strip(), "link": arr_link(app, slug)}
               for (title, app, slug), eps in sorted(titles.items(), key=lambda t: (-len(t[1]), t[0][0]))]
    return {"failed": len(releases), "replaced": sum(not gone for gone in releases.values()), "waiting_count": len(lost), "waiting": waiting[:8]}


def by_title(files, n=6):
    """The titles these files belong to, the most files first: {title, n, unit, link}; a single episode is named."""
    groups = {}
    for f in files:
        groups.setdefault((f["app"], f["title"]), []).append(f)
    out = []
    for (app, title), fs in sorted(groups.items(), key=lambda g: -len(g[1]))[:n]:
        one = len(fs) == 1 and fs[0].get("ep")
        out.append({"title": f"{title} {one}" if one else title, "n": len(fs), "unit": "episode" if app == "sonarr" and len(fs) > 1 else None,
                    "link": arr_link(app, fs[0].get("slug"))})
    return out


def library_numbers(raw, silent):
    """What the library holds: whether it plays, what's missing, language, picture, upgrades."""
    lib, language = raw["library"], raw.get("language")
    files, missing = lib["files"], lib["missing"]
    no_lang = [f for f in files if not f.get("in_lang")]
    # files many TVs can't play as they are: Emby converts them, and HDR comes out washed out
    av1 = [f for f in files if f.get("codec") == "AV1"]
    dv_only = [f for f in files if f.get("range") == "DV" and f.get("codec") != "AV1"]
    lines = Counter(next((n for n in (2160, 1080, 720) if (f.get("resolution") or 0) >= n), 0) for f in files)
    missing_titles = [{"title": t, "n": n, "unit": "episode", "link": arr_link("sonarr", slug)}
                      for (t, slug), n in Counter(map(tuple, missing["episode_titles"])).most_common(6)] \
        + [{"title": t, "n": 1, "link": arr_link("radarr", slug)} for t, slug in missing["movie_titles"][:4]]
    return {
        "files": len(files), "series": lib["series"], "episodes": sum(f["app"] == "sonarr" for f in files), "movies": lib["movies"],
        "plays": playable(files) if lib["checked"] else None,
        "missing": {"episodes": None if "sonarr" in silent else missing["episodes"], "movies": None if "radarr" in silent else missing["movies"],
                    "titles": missing_titles},
        "language": {"name": language, "pct": pct(len(files) - len(no_lang), len(files)), "other": len(no_lang), "titles": by_title(no_lang)} if language else None,
        "picture": {"2160p": lines[2160], "1080p": lines[1080], "720p": lines[720], "lower": lines[0], "hdr": sum(bool(f.get("range")) for f in files),
                    "av1": len(av1), "av1_titles": by_title(av1, 5), "dv_only": len(dv_only), "dv_titles": by_title(dv_only, 5),
                    # whether AV1 is actually a problem here: what the household's players did with it lately
                    "av1_players": history.codec_players("AV1", time.time() - 30 * 86400) if av1 else None},
        "upgrades": {"done": sum(h.get("eventType") in ("episodeFileDeleted", "movieFileDeleted") and (h.get("data") or {}).get("reason") == "Upgrade"
                                 for h in raw["sonarr_history"] + raw["radarr_history"]),
                     "waiting": sum(bool(f["cutoff"]) and f["score"] < f["cutoff"] for f in files)},
    }


def playable(files):
    """How many files AIOStreams found with parts missing or gone from usenet, and which titles; the ones that are gone come first."""
    bad = [f for f in files if f.get("usenet")]
    titles = {}
    for f in bad:
        titles.setdefault((f["app"], f["title"]), []).append(f)
    gone = lambda fs: sum(f["usenet"] == "failed" for f in fs)
    items = []
    for (app, title), fs in sorted(titles.items(), key=lambda t: (-gone(t[1]), -len(t[1]))):
        episodes = sorted({f["ep"] for f in fs if f.get("ep")})
        label = f"{title} {episodes[0]}" if len(episodes) == 1 else f"{title} ({plural(len(episodes) or len(fs), 'episode')})" if app == "sonarr" else title
        items.append({"title": label, "link": arr_link(app, fs[0].get("slug")), "dead": gone(fs) > 0})
    return {"files": len(files), "dead": gone(bad), "degraded": len(bad) - gone(bad), "items": items[:8], "more": max(0, len(items) - 8)}

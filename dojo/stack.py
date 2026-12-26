"""Library's numbers: pure arithmetic over what collect_stack() in app.py gathered from
the apps (Seerr's requests, Sonarr's and Radarr's history, Emby's plays, AIOStreams' checks), joined
up across them. Nothing in here talks to an app, so tests can feed it made-up data."""
import re
import time
from collections import Counter
from datetime import datetime

import history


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


def aio_indexer(name, aio_rows, hosts):
    """AIOStreams' completeness numbers for a Sonarr/Radarr indexer. AIOStreams names an indexer
    by the host its NZB came from (e.g. api.example.io), Sonarr/Radarr by the name in Prowlarr,
    so match through Prowlarr's address for that indexer, else by the name itself."""
    clean = re.sub(r"\s*\(Prowlarr\)$", "", name or "")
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
    m = r.get("media") or {}
    tv = r.get("type") == "tv"
    if status == 2:
        return {"port": 5055, "path": f"/{'tv' if tv else 'movie'}/{m.get('tmdbId')}", "app": "Seerr"} if m.get("tmdbId") else None
    slug = m.get("externalServiceSlug")
    if tv:
        if slug:
            return {"port": 8989, "path": f"/series/{slug}", "app": "Sonarr"}
        return {"port": 8989, "path": f"/add/new?term=tvdb%3A{m['tvdbId']}", "app": "Sonarr"} if m.get("tvdbId") else None
    ref = slug or m.get("tmdbId")
    return {"port": 7878, "path": f"/movie/{ref}", "app": "Radarr"} if ref else None


def compute_stack(raw):
    """Pure arithmetic over collect_stack()'s data, so it can be tested on its own."""
    now, hours = raw["now"], raw["hours"]
    start = now - hours * 3600
    out = {"window": raw["window"]}

    # ── flow: requested → grabbed → in library → watched
    reqs = [r for r in raw["requests"] if ts(r.get("createdAt")) >= start]
    def media_key(m, kind):
        return (kind, str(m.get("tmdbId") or m.get("tvdbId") or ""))
    req_keys = {media_key(r.get("media") or {}, r.get("type")) for r in reqs}
    events = [("sonarr", h) for h in raw["sonarr_history"]] + [("radarr", h) for h in raw["radarr_history"]]
    grabs = [(a, h) for a, h in events if h.get("eventType") == "grabbed"]
    imports = [(a, h) for a, h in events if h.get("eventType") in ("downloadFolderImported", "episodeFileImported", "movieFileImported")]
    failed = [(a, h) for a, h in events if h.get("eventType") in ("downloadFailed", "importFailed")]

    tmdb_played = set()
    items = {i.get("Id"): i for i in raw["played_items"]}
    plays = [a for a in raw["activity"] if is_play(a)]
    for a in plays:
        it = items.get(a.get("ItemId")) or {}
        series = items.get(it.get("SeriesId")) or {}
        prov = (series or it).get("ProviderIds") or {}
        kind = "tv" if it.get("SeriesId") else "movie"
        if prov.get("Tmdb"):
            tmdb_played.add((kind, str(prov["Tmdb"])))
        if prov.get("Tvdb"):
            tmdb_played.add((kind, str(prov["Tvdb"])))
    watched_requests = sum(1 for k in req_keys if k in tmdb_played)
    available = [r for r in reqs if (r.get("media") or {}).get("status") in (4, 5)]

    to_play = []
    for r in available:
        added = ts((r.get("media") or {}).get("mediaAddedAt"))
        created = ts(r.get("createdAt"))
        if added and created and added >= created:
            to_play.append((added - created) / 60)
    stuck = []
    for r in reqs:
        st = (r.get("media") or {}).get("status")
        age_h = (now - ts(r.get("createdAt"))) / 3600
        if st in (2, 3) and age_h >= 2:
            stuck.append({"title": r.get("_title") or "?", "age_h": round(age_h), "by": (r.get("requestedBy") or {}).get("displayName", ""),
                          "status": "waiting for approval" if st == 2 else "no release found yet",
                          "link": stuck_link(r, st)})
    stuck.sort(key=lambda x: -x["age_h"])
    out["flow"] = {
        "requested": len(reqs), "available": len(available), "watched": watched_requests,
        "grabs": len(grabs), "imports": len(imports), "failed": len(failed),
        "minutes_to_play_median": round(median(to_play)) if to_play else None,
        "minutes_to_play_worst": round(max(to_play)) if to_play else None,
        "stuck": stuck[:8],
    }

    # ── indexers: what each one actually got into the library
    by_dl = {}
    for a, h in grabs:
        if h.get("downloadId"):
            by_dl[h["downloadId"]] = (h.get("data") or {}).get("indexer") or "unknown"
    rows = {}
    def row(name):
        return rows.setdefault(name, {"indexer": name, "grabs": 0, "imported": 0, "failed": 0})
    for a, h in grabs:
        row((h.get("data") or {}).get("indexer") or "unknown")["grabs"] += 1
    for a, h in imports:
        if h.get("downloadId") in by_dl:
            row(by_dl[h["downloadId"]])["imported"] += 1
    for a, h in failed:
        if h.get("downloadId") in by_dl:
            row(by_dl[h["downloadId"]])["failed"] += 1
    # completeness per indexer: AIOStreams' nightly verdict on the releases grabbed in this window.
    # Sonarr/Radarr usually upload the NZB itself (AIOStreams then only knows "local-nzb://…"), so
    # the reliable link is the download id: the grab in Sonarr/Radarr's history names the indexer,
    # AIOStreams' library entry with that id has the verdict. A link that names it is the fallback.
    by_ix = {}
    def tally(ix, status):
        if ix and status in ("available", "degraded", "failed"):
            c = by_ix.setdefault(ix, {"ok": 0, "checked": 0, "missing": 0})
            c["checked"] += 1
            c["ok"] += status == "available"
            c["missing"] += status == "failed"
    # match by download id, else by release name (the grab's title is the NZB's name in AIOStreams)
    rel = lambda x: re.sub(r"[^a-z0-9]", "", re.sub(r"\.nzb$", "", (x or "").lower()))
    aio_by_nzo = {g["nzo"]: g for g in raw.get("aio_grabs") or [] if g.get("nzo")}
    aio_by_name = {rel(g.get("name")): g for g in raw.get("aio_grabs") or [] if g.get("name")}
    used = set()
    for a, h in grabs:
        ix = re.sub(r"\s*\(Prowlarr\)$", "", (h.get("data") or {}).get("indexer") or "").lower()
        g = aio_by_nzo.get(h.get("downloadId")) or aio_by_name.get(rel(h.get("sourceTitle")))
        if ix and g and id(g) not in used:
            tally(ix, g["status"])
            used.add(id(g))
    for g in raw.get("aio_grabs") or []:
        if id(g) not in used and g["indexer"] and g["added"] >= start:
            tally(g["indexer"], g["status"])
    for r_ in rows.values():
        a_ = by_ix.get(re.sub(r"\s*\(Prowlarr\)$", "", r_["indexer"]).lower()) \
            or aio_indexer(r_["indexer"], (raw["aio_stats"] or {}).get("indexers") or [], raw.get("indexer_hosts") or {})
        r_["complete_pct"] = round(100 * a_["ok"] / a_["checked"]) if a_ and a_["checked"] else None
        r_["dead_on_arrival"] = a_["missing"] if a_ else None
        r_["landed_pct"] = pct(r_["imported"], r_["grabs"])
    out["indexers"] = sorted(rows.values(), key=lambda r: -r["grabs"])
    out["indexer_check"] = {"aio": None if raw.get("aio_grabs") is None else len(raw["aio_grabs"]), "matched": len(used)}

    # ── self-healing: releases that broke, and whether what they held came back. A season pack that
    # gets marked failed logs one entry per episode, though only the bad episode's file was deleted
    # (lib/cutcheck.sh), so a release counts once, and only what has no file now is still waiting.
    def item(a, h):
        return ("ep", h.get("episodeId")) if a == "sonarr" else ("mv", h.get("movieId"))
    # Radarr's history leaves hasFile out of the movie it names (Sonarr's episode has it), so a film
    # has a file when the library holds one for it
    movie_files = {f.get("owner") for f in (raw.get("library") or {}).get("files") or [] if f.get("app") == "radarr"}
    came_back = {}
    for a, i in imports:
        came_back[item(a, i)] = max(came_back.get(item(a, i), 0), ts(i.get("date")))
    releases, lost = {}, {}
    for a, h in failed:
        rel = releases.setdefault((a, h.get("downloadId") or h.get("sourceTitle") or id(h)), set())
        k = item(a, h)
        media = (h.get("episode") if a == "sonarr" else h.get("movie")) or {}
        has_file = media.get("hasFile") or (a == "radarr" and h.get("movieId") in movie_files)
        if has_file or came_back.get(k, 0) > ts(h.get("date")):
            continue
        rel.add(k)
        if a == "sonarr":
            show = h.get("series") or {}
            lost[k] = (show.get("title", "?"), a, show.get("titleSlug"), f"S{media.get('seasonNumber', 0):02d}E{media.get('episodeNumber', 0):02d}")
        else:
            lost[k] = (media.get("title", "?"), a, media.get("titleSlug"), "")
    groups = {}
    for title, a, slug, ep in lost.values():
        groups.setdefault((title, a, slug), []).append(ep)
    waiting = []
    for (title, a, slug), eps in sorted(groups.items(), key=lambda g: (-len(g[1]), g[0][0])):
        label = f"{title} {eps[0]}".strip() if len(eps) == 1 else f"{title} ({len(eps)} episodes)"
        waiting.append({"title": label, "link": arr_link(a, slug)})
    out["healing"] = {"failed": len(releases), "replaced": sum(1 for r in releases.values() if not r),
                      "waiting_count": len(lost), "waiting": waiting[:8]}

    # ── library: what it holds, whether it plays, what's missing, language, picture, upgrades
    lib = raw["library"]
    files = lib["files"]
    n = len(files)
    lang_name = raw.get("language") or ""
    in_lang = [f for f in files if f.get("in_lang")]
    other = Counter((f["title"], f["app"]) for f in files if not f.get("in_lang"))
    first_ep, slugs = {}, {}
    for f in files:
        slugs.setdefault((f["title"], f["app"]), f.get("slug"))
        if not f.get("in_lang") and f["app"] == "sonarr":
            first_ep.setdefault(f["title"], f.get("ep") or "")

    def lang_title(key, c):
        title, app_ = key
        link = arr_link(app_, slugs.get(key))
        if app_ != "sonarr":
            return {"title": title, "n": 1, "link": link}
        if c == 1:
            return {"title": f"{title} {first_ep.get(title, '')}".strip(), "n": 1, "link": link}
        return {"title": title, "n": c, "unit": "episode", "link": link}
    by_audio = sum(1 for f in files if f.get("lang_by") == "audio")
    res = Counter()
    for f in files:
        r = f.get("resolution") or 0
        res["2160p" if r >= 2160 else "1080p" if r >= 1080 else "720p" if r >= 720 else "lower"] += 1
    hdr = sum(1 for f in files if f.get("range"))
    # files many TVs can't play as they are: Emby converts them, and HDR comes out washed out
    hard = []
    for f in files:
        why = "AV1" if f.get("codec") == "AV1" else "Dolby Vision without HDR" if f.get("range") == "DV" else None
        if why:
            hard.append((f, why))
    hard_groups = {"AV1": {}, "DV": {}}
    for f, why in hard:
        g = hard_groups["AV1" if why == "AV1" else "DV"].setdefault(
            (f["title"], f["app"]), {"title": f["title"], "app": f["app"], "n": 0, "link": arr_link(f["app"], f.get("slug"))})
        g["n"] += 1

    def hard_titles(groups):
        return [{"title": g["title"], "n": g["n"], "unit": "episode" if g["app"] == "sonarr" else None, "link": g["link"]}
                for g in sorted(groups.values(), key=lambda g: -g["n"])[:5]]
    below = sum(1 for f in files if f["cutoff"] and f["score"] < f["cutoff"])
    upgraded = sum(1 for h in raw["sonarr_history"] + raw["radarr_history"]
                   if h.get("eventType") in ("episodeFileDeleted", "movieFileDeleted") and (h.get("data") or {}).get("reason") == "Upgrade")
    miss = lib["missing"]
    plays = None
    if lib["plays"]:
        bad = [f for f in files if f.get("usenet")]
        groups = {}
        for f in bad:
            g = groups.setdefault((f["title"], f["app"]), {"title": f["title"], "app": f["app"], "link": arr_link(f["app"], f.get("slug")),
                                                         "eps": [], "dead": 0, "degraded": 0})
            g["dead" if f["usenet"] == "failed" else "degraded"] += 1
            if f.get("ep"):
                g["eps"].append(f["ep"])
        items = []
        for g in sorted(groups.values(), key=lambda g: -(g["dead"] * 1000 + g["degraded"])):
            label = g["title"]
            if g["app"] == "sonarr":
                eps = sorted(set(g["eps"]))
                label += f" {eps[0]}" if len(eps) == 1 else f" ({len(eps)} episodes)"
            items.append({"title": label, "link": g["link"], "dead": g["dead"] > 0})
        plays = {"files": n, "unused": lib["plays"]["unused"], "degraded": sum(1 for f in bad if f["usenet"] == "degraded"),
                 "dead": sum(1 for f in bad if f["usenet"] == "failed"), "items": items[:8], "more": max(0, len(items) - 8)}
    # an app that didn't answer: its share is unknown, not nothing
    silent = set(raw.get("no_answer") or ())
    out["no_answer"] = [APP_PORTS[a][1] for a in sorted(silent) if a in APP_PORTS]
    out["library"] = {
        "files": n, "series": lib["series"], "episodes": sum(1 for f in files if f["app"] == "sonarr"), "movies": lib["movies"],
        "plays": plays,
        "missing": {"episodes": None if "sonarr" in silent else miss["episodes"], "movies": None if "radarr" in silent else miss["movies"],
                    "titles": [{"title": t, "n": c, "unit": "episode", "link": arr_link("sonarr", sl)}
                               for (t, sl), c in Counter(map(tuple, miss["episode_titles"])).most_common(6)]
                              + [{"title": t, "n": 1, "link": arr_link("radarr", sl)} for t, sl in miss["movie_titles"][:4]]},
        "language": {"name": lang_name, "pct": pct(len(in_lang), n), "other": n - len(in_lang),
                     "by_audio": by_audio,
                     "titles": [lang_title(k, c) for k, c in other.most_common(6)]} if lang_name else None,
        "picture": {"2160p": res["2160p"], "1080p": res["1080p"], "720p": res["720p"], "lower": res["lower"], "hdr": hdr,
                    "av1": sum(1 for _, w in hard if w == "AV1"), "dv_only": sum(1 for _, w in hard if w != "AV1"),
                    # whether AV1 is actually a problem here: what the household's players did with it lately
                    "av1_players": history.codec_players("AV1", time.time() - 30 * 86400) if any(w == "AV1" for _, w in hard) else None,
                    "av1_titles": hard_titles(hard_groups["AV1"]), "dv_titles": hard_titles(hard_groups["DV"])},
        "upgrades": {"done": upgraded, "waiting": below},
    }

    out["livetv"] = raw.get("livetv")        # Library notes when live TV isn't reachable
    return out

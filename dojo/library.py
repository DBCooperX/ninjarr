"""Library: files that broke and what came of them, searching and replacing, and what only shows when the
apps are joined up: request → grab → library → watched, which indexer actually fed the library, whether
dead releases got replaced, and whether the library ends up the way the quality rules intend."""
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import requests
from flask import Blueprint, abort, jsonify, request

import files
from aiostreams import aio_get, aio_grabs_by_indexer, aio_library, indexer_hosts
from common import DATA, STATE, _cache, cached, call, env_read, get_json, parallel, plural, silent_apps
from health import cutcheck_entries, library_check, viewer_reports
from live import publish
from stack import compute_stack, is_play
from sysstats import nice
from watching import live_snapshot, preferred_language, seerr_title

bp = Blueprint("library", __name__)

# how Sonarr/Radarr's media info names audio tracks (ISO 639 codes, sometimes the name itself)
LANG_CODES = {"German": "ger deu de", "French": "fre fra fr", "Spanish": "spa es", "Italian": "ita it",
              "Dutch": "dut nld nl", "Portuguese": "por pt", "Polish": "pol pl", "Swedish": "swe sv",
              "Danish": "dan da", "Norwegian": "nor nob nno no nb", "Finnish": "fin fi", "Czech": "cze ces cs",
              "Hungarian": "hun hu", "Turkish": "tur tr", "Russian": "rus ru", "Japanese": "jpn ja",
              "Korean": "kor ko", "Chinese": "chi zho zh", "Greek": "gre ell el", "English": "eng en"}


def has_language(f, lang):
    """Whether a Sonarr/Radarr file has audio in LANG. The audio tracks themselves (media info) count first: a
    dual-language release named without its language (e.g. only "DL") is parsed as English, but its German track is
    right there. Then the release name."""
    if not lang:
        return False
    audio = set(re.split(r"[\s/,|;]+", ((f.get("mediaInfo") or {}).get("audioLanguages") or "").lower()))
    return bool(audio & {*LANG_CODES.get(lang, "").split(), lang.lower()}) \
        or any(c.get("name") == f"{lang} Audio" for c in f.get("customFormats") or []) \
        or any((x or {}).get("name") == lang for x in f.get("languages") or [])


def library_file(path):
    """A library file the way the host notes it (/library/tv/Show/Season 01/…): which app it's from, its name,
    and its title ("Show S01E02", or the movie's folder)."""
    parts = path.split("/library/", 1)[-1].split("/")
    title = parts[1] if len(parts) > 2 else parts[-1]
    episode = re.search(r"[Ss](\d{1,2})[Ee](\d{1,3})", parts[-1]) if parts[0] == "tv" else None
    return {"app": "radarr" if parts[0] == "movies" else "sonarr", "file": parts[-1],
            "title": f"{title} S{int(episode[1]):02d}E{int(episode[2]):02d}" if episode else title}


@bp.get("/api/filecheck")
def api_filecheck():
    """Library: files that broke while playing and their full reads (lib/cutcheck.sh), every damaged
    copy in 30 days, viewers' reports and AIOStreams' own check."""
    # the full read of each (lib/cutcheck.sh verify_files): none yet = queued · reading · unclear · damaged
    reads = {r[0]: {"check": r[1], "check_at": int(r[2])} for r in files.read_rows(STATE / "cutcheck.verify")
             if len(r) >= 3 and r[1] in ("reading", "unclear", "damaged") and r[2].isdigit()}
    # broke while playing: read in full next, or waits for Replace or Keep
    review = [{"at": int(r[0]), "id": r[1], **library_file(r[2]), "why": r[4] if len(r) > 4 and r[4] in ("zeros", "breaks") else "other",
               **reads.get(r[1], {"check": "queued", "check_at": 0})}
              for r in files.read_rows(STATE / "cutcheck.review") if len(r) >= 4 and r[0].isdigit() and re.fullmatch(r"[0-9a-f]{12}", r[1])]
    # whole-file reads in 30 days and what came of them
    since = time.time() - 30 * 86400
    verified = [{"at": int(r[0]), "result": r[1], **library_file(r[2]), "seconds": int(r[3]) if r[3].isdigit() else 0}
                for r in files.read_rows(STATE / "cutcheck.verified")
                if len(r) == 4 and r[0].isdigit() and int(r[0]) >= since and r[1] in ("fine", "replaced", "manual", "damaged", "unclear")]
    paused = files.read_rows(STATE / "cutcheck.paused")
    newest_first = lambda rows: sorted(rows, key=lambda r: -r["at"])
    return jsonify(review=newest_first(review), verified=newest_first(verified), events=cutcheck_entries(30), aio=library_check(),
                   reports=viewer_reports(30), reports_on=env_read().get("REPORTS", "no") == "yes",
                   paused="off" if paused and paused[0][0].strip() == "off" else None)       # the host replaces nothing on its own (cut_paused)


@bp.get("/api/reports/<rid>/details")
def api_report_details(rid):
    """Library → "Copy details": every app's logs on a viewer's report (lib/debug.sh), already
    cleaned of keys and addresses on the host, for pasting into a bug report."""
    if not re.fullmatch(r"[0-9a-f]{16}", rid):
        return jsonify(ok=False, message="No such report."), 404
    try:
        text = (STATE / "reports" / "details" / f"{rid}.txt").read_text(errors="replace")[:200_000]
    except OSError:
        return jsonify(ok=False, message="No details for this report yet."), 404
    return jsonify(ok=True, text=text)


AT_ONCE = 25        # titles one press asks Sonarr or Radarr to search for: indexers allow only so many searches


def the_library(env):
    return cached("library", 600, lambda: collect_library(env))


def search_again(app, env, wanted):
    """Has Sonarr or Radarr look for other releases of the titles WANTED picks files of → how many it was asked for, how many there are."""
    ids = sorted({f["owner"] for f in the_library(env)["files"] if f["app"] == app and f.get("owner") and wanted(f)})
    now = ids[:AT_ONCE]
    for body in [{"name": "SeriesSearch", "seriesId": i} for i in now] if app == "sonarr" else [{"name": "MoviesSearch", "movieIds": now}] if now else []:
        call(app, "/api/v3/command", env, "POST", json=body)
    return len(now), len(ids)


def replace_broken(app, env):
    """Files whose release AIOStreams found incomplete or gone: the release goes on the blocklist
    (marked failed, so it's never grabbed again), the file is removed, and a search starts for
    another release. File ids keep this safe if Sonarr or Radarr replaced one meanwhile."""
    todo = [f for f in the_library(env)["files"] if f["app"] == app and f.get("usenet") and f.get("id")][:AT_ONCE]
    if not todo:
        return True, "Nothing to replace."
    for nzo in {f["nzo"] for f in todo if f.get("nzo")}:
        grabs = (get_json(app, f"/api/v3/history?downloadId={nzo}&eventType=1&pageSize=10", env, {}) or {}).get("records") or []
        if grabs:
            call(app, f"/api/v3/history/failed/{grabs[0]['id']}", env, "POST")
    search = []
    for f in todo:
        if app == "sonarr":
            episodes = [e["id"] for e in get_json("sonarr", f"/api/v3/episode?episodeFileId={f['id']}", env, []) or []]
            if call("sonarr", f"/api/v3/episodefile/{f['id']}", env, "DELETE").ok:
                search += episodes
        elif call("radarr", f"/api/v3/moviefile/{f['id']}", env, "DELETE").ok:
            search.append(f["owner"])
    if search:
        call(app, "/api/v3/command", env, "POST", json={"name": "EpisodeSearch", "episodeIds": search} if app == "sonarr" else {"name": "MoviesSearch", "movieIds": search})
    _cache.pop("library", None)
    publish({"src": app, "toast": None}, library=True)
    if not search:
        return False, f"{nice(app)} didn't take any of them. Its log says why."
    return True, f"{nice(app)} is looking for a complete release of {plural(len(search), 'episode' if app == 'sonarr' else 'movie')}."


def search_missing(app, env):
    call(app, "/api/v3/command", env, "POST", json={"name": "MissingEpisodeSearch" if app == "sonarr" else "MissingMoviesSearch"}).raise_for_status()
    return True, f"{nice(app)} is looking for everything that's missing."


def find_language(app, env):
    """Titles with a file that has no audio in the preferred language."""
    return searched(app, *search_again(app, env, lambda f: not f.get("in_lang")), "a release in your language", "Everything is already in your language.")


def find_better(app, env):
    """Titles in a format many TVs can't play as it is."""
    return searched(app, *search_again(app, env, lambda f: f.get("codec") == "AV1" or f.get("range") == "DV"), "better versions", "Nothing to look for.")


def searched(app, now, total, what, none):
    if not total:
        return True, none
    titles = f"{now} series" if app == "sonarr" else plural(now, "movie")
    return True, f"{nice(app)} is looking for {what} of {titles}{f' ({total - now} more next time)' if total > now else ''}."


ACTIONS = {"search-missing": search_missing, "upgrade-language": find_language, "upgrade-hard": find_better, "replace-broken": replace_broken}


@bp.post("/api/library/<app_name>/<action>")
def api_library(app_name, action):
    if app_name not in ("sonarr", "radarr") or action not in ACTIONS:
        abort(404)
    try:
        ok, message = ACTIONS[action](app_name, env_read())
    except requests.RequestException:
        return jsonify(ok=False, message=f"{nice(app_name)} isn't answering."), 502
    return jsonify(ok=ok, message=message)


WINDOW_HOURS = {"24h": 24, "7d": 168, "30d": 720}


def iso_since(hours):
    return datetime.fromtimestamp(time.time() - hours * 3600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def collect_stack(env, window):
    """Everything the Library page needs, fetched from the apps."""
    hours = WINDOW_HOURS[window]
    since = iso_since(hours)
    emby = lambda path: (get_json("emby", path, env, {}) or {}).get("Items", [])
    got = parallel({
        "requests": lambda: (get_json("seerr", "/api/v1/request?take=200&skip=0&sort=added&filter=all", env, {}) or {}).get("results", []),
        "sonarr_history": lambda: get_json("sonarr", f"/api/v3/history/since?date={since}&includeSeries=true&includeEpisode=true", env, []) or [],
        "radarr_history": lambda: get_json("radarr", f"/api/v3/history/since?date={since}&includeMovie=true", env, []) or [],
        "activity": lambda: emby(f"/emby/System/ActivityLog/Entries?MinDate={since}&Limit=1000"),
        "aio_stats": lambda: aio_get(f"/usenet/stats?window={window}", env) or {}})
    items = []
    if played := list({a["ItemId"] for a in got["activity"] if a.get("ItemId") and is_play(a)})[:200]:
        items = emby("/emby/Items?Recursive=true&Fields=ProviderIds&Ids=" + ",".join(played))
        if series := {i["SeriesId"] for i in items if i.get("SeriesId")}:
            items = items + emby("/emby/Items?Fields=ProviderIds&Ids=" + ",".join(series))
    return {**got, "window": window, "hours": hours, "now": time.time(), "played_items": items,
            "livetv": live_snapshot(env)["livetv"],
            "indexer_hosts": cached("indexer-hosts", 600, lambda: indexer_hosts(env)),
            "aio_grabs": cached("aio-grabs", 600, lambda: aio_grabs_by_indexer(env)),
            "library": the_library(env), "language": preferred_language(env), "no_answer": silent_apps()}


def episode_code(f):
    """S03E07 from an episode file's name (Sonarr's file list doesn't carry episode numbers)."""
    m = re.search(r"(?i)\bS(\d{1,2})[ ._-]?E(\d{1,3})(?:[ ._-]?E?(\d{1,3}))?", f.get("relativePath") or f.get("sceneName") or "")
    if not m:
        return f"season {f.get('seasonNumber')}" if f.get("seasonNumber") is not None else ""
    code = f"S{int(m.group(1)):02d}E{int(m.group(2)):02d}"
    return code + (f"-E{int(m.group(3)):02d}" if m.group(3) else "")


def release_of(f):
    """The AIOStreams release a library file plays from, read from its symlink: AIOStreams links by
    id (/mnt/aiostreams/usenet/by-id/<nzbHash>/<file number>/<file>), and that id is returned."""
    path = f.get("path") or ""
    if not path.startswith("/library/"):
        return None
    try:
        parts = Path(os.readlink(DATA / path.lstrip("/"))).parts
    except OSError:
        return None
    if "by-id" in parts and len(parts) > parts.index("by-id") + 1:
        return parts[parts.index("by-id") + 1]
    return None


def picture_of(f):
    """Codec and HDR kind from a file's media info (the release name when Sonarr/Radarr didn't read it)."""
    mi = f.get("mediaInfo") or {}
    codec = (mi.get("videoCodec") or "").upper()
    rng = (mi.get("videoDynamicRangeType") or mi.get("videoDynamicRange") or "").upper()
    name = f.get("sceneName") or f.get("relativePath") or ""
    if not codec and re.search(r"(?i)\bAV1\b", name):
        codec = "AV1"
    if not rng:
        dv = re.search(r"(?i)\b(dv|dovi|dolby[ ._-]?vision)\b", name)
        hdr = re.search(r"(?i)\bhdr(10)?\+?\b|\bhlg\b", name)
        rng = "DV HDR10" if dv and hdr else "DV" if dv else "HDR10" if hdr else ""
    return {"codec": codec, "range": rng}


def collect_library(env):
    """The library as Sonarr, Radarr and AIOStreams see it, refreshed every 10 minutes (at once
    when one of them didn't answer)."""
    got = parallel({"series": lambda: get_json("sonarr", "/api/v3/series", env, []) or [],
                    "movies": lambda: get_json("radarr", "/api/v3/movie", env, []) or [],
                    # aired, monitored, no file yet
                    "wanted": lambda: get_json("sonarr", "/api/v3/wanted/missing?pageSize=250&monitored=true&includeSeries=true", env, {}) or {},
                    **{f"profiles-{app}": (lambda app=app: get_json(app, "/api/v3/qualityprofile", env, []) or []) for app in ("sonarr", "radarr")}})
    series, movies, wanted = got["series"], got["movies"], got["wanted"]
    cutoff = {(app, p["id"]): p.get("cutoffFormatScore") or 0 for app in ("sonarr", "radarr") for p in got[f"profiles-{app}"]}
    lang = preferred_language(env)

    def entry(app, owner, f, **more):
        return {"app": app, "title": owner.get("title"), "slug": owner.get("titleSlug"), "owner": owner["id"], "id": f.get("id"),
                "in_lang": has_language(f, lang), "from": release_of(f), "release": f.get("sceneName") or f.get("relativePath") or "",
                "score": f.get("customFormatScore") or 0, "cutoff": cutoff.get((app, owner.get("qualityProfileId")), 0),
                "resolution": (f.get("quality") or {}).get("quality", {}).get("resolution"), **picture_of(f), **more}

    # Sonarr lists episode files one series at a time: ask for all of them at once
    with_files = [s for s in series if (s.get("statistics") or {}).get("episodeFileCount")]
    episodes = parallel({s["id"]: (lambda i=s["id"]: get_json("sonarr", f"/api/v3/episodefile?seriesId={i}", env, []) or []) for s in with_files})
    found = [entry("sonarr", s, f, ep=episode_code(f)) for s in with_files for f in episodes[s["id"]]]
    found += [entry("radarr", m, m["movieFile"]) for m in movies if m.get("movieFile")]

    missing_eps = [((r.get("series") or {}).get("title") or "?", (r.get("series") or {}).get("titleSlug")) for r in wanted.get("records") or []]
    missing_movies = [(m.get("title"), m.get("titleSlug")) for m in movies if m.get("monitored") and not m.get("hasFile") and m.get("isAvailable")]
    return {"files": found, "series": len(with_files), "movies": sum(1 for m in movies if m.get("hasFile")), "checked": add_verdicts(found, env),
            "missing": {"episodes": wanted.get("totalRecords", len(missing_eps)), "episode_titles": missing_eps,
                        "movies": len(missing_movies), "movie_titles": missing_movies[:8]}}


def add_verdicts(found, env):
    """Notes on each file what AIOStreams' nightly check says of the release it plays from, if that has parts missing ("degraded")
    or is gone ("failed"). False when AIOStreams doesn't answer."""
    problems = {}
    for status in ("degraded", "failed"):
        entries = aio_library(env, (status,), sort="activity", cap=1000)
        if entries is None:
            return False
        for e in entries:
            verdict = {"usenet": status, "nzo": e.get("nzoId") or e.get("nzbHash")}
            problems |= {k: verdict for k in (e.get("nzbHash"), e.get("nzoId"), e.get("name")) if k}
    for f in found:
        # a file known by its link only takes that release's verdict: AIOStreams can hold a
        # failed earlier copy under the same name while the file plays a healthy one
        f.update(problems.get(f["from"] or f["release"]) or {})
    return True


@bp.get("/api/stack")
def api_stack():
    env = env_read()
    window = request.args.get("window", "7d")
    if window not in WINDOW_HOURS:
        window = "7d"
    raw = cached(f"stack-{window}", 30, lambda: collect_stack(env, window))
    # Seerr's request list has no titles; look up the few the page shows
    for r in raw["requests"]:
        if "_title" not in r and (r.get("media") or {}).get("status") in (2, 3):
            r["_title"] = seerr_title(r.get("type"), (r.get("media") or {}).get("tmdbId"), env)
    return jsonify(compute_stack(raw))

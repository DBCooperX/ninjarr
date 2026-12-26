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

from aiostreams import aio_get, aio_grabs_by_indexer, aio_library, indexer_hosts
from common import DATA, STATE, _cache, cached, call, env_read, get_json, parallel, plural, silent_apps
from health import cutcheck_entries, library_check, viewer_reports
from live import publish
from stack import compute_stack, is_play
from watching import live_snapshot, preferred_language, seerr_title

bp = Blueprint("library", __name__)

# how Sonarr/Radarr's media info names audio tracks (ISO 639 codes, sometimes the name itself)
LANG_CODES = {"German": "ger deu de", "French": "fre fra fr", "Spanish": "spa es", "Italian": "ita it",
              "Dutch": "dut nld nl", "Portuguese": "por pt", "Polish": "pol pl", "Swedish": "swe sv",
              "Danish": "dan da", "Norwegian": "nor nob nno no nb", "Finnish": "fin fi", "Czech": "cze ces cs",
              "Hungarian": "hun hu", "Turkish": "tur tr", "Russian": "rus ru", "Japanese": "jpn ja",
              "Korean": "kor ko", "Chinese": "chi zho zh", "Greek": "gre ell el", "English": "eng en"}


def file_language(f, lang):
    """Whether a Sonarr/Radarr file has audio in LANG, and how we know. The audio tracks themselves
    (media info) count first: a dual-language release named without its language (e.g. only "DL")
    is parsed as English, but its German track is right there. Then the release name."""
    f = f or {}
    if not lang:
        return False, None
    audio = re.split(r"[\s/,|;]+", ((f.get("mediaInfo") or {}).get("audioLanguages") or "").lower())
    audio = {a for a in audio if a}
    if audio & set(LANG_CODES.get(lang, "").split() + [lang.lower()]):
        return True, "audio"
    if any(c.get("name") == f"{lang} Audio" for c in f.get("customFormats") or []) \
            or any((l or {}).get("name") == lang for l in f.get("languages") or []):
        return True, "name"
    return False, "audio" if audio else "name"


@bp.get("/api/filecheck")
def api_filecheck():
    """Library: files that broke while playing and their full reads (lib/cutcheck.sh), every damaged
    copy in 30 days, viewers' reports and AIOStreams' own check."""
    # the full read of each (lib/cutcheck.sh verify_files): none yet = queued · reading · unclear · damaged
    verify = {}
    for r in (ln.split("\t") for ln in _state_lines("cutcheck.verify")):
        if len(r) >= 3 and r[1] in ("reading", "unclear", "damaged") and r[2].isdigit():
            verify[r[0]] = {"state": r[1], "since": int(r[2])}
    def title_of(parts):
        """'Show S01E02' for an episode (folder + the episode in its file name), the folder for a movie."""
        t = parts[1] if len(parts) > 2 else parts[-1]
        m = re.search(r"[Ss](\d{1,2})[Ee](\d{1,3})", parts[-1]) if parts[0] == "tv" else None
        return f"{t} S{int(m[1]):02d}E{int(m[2]):02d}" if m else t

    review = []   # broke while playing: read in full next, or waits for Replace or Keep
    for r in (ln.split("\t") for ln in _state_lines("cutcheck.review")):
        if len(r) >= 4 and r[0].isdigit() and re.fullmatch(r"[0-9a-f]{12}", r[1]):
            parts = r[2].split("/library/", 1)[-1].split("/")
            v = verify.get(r[1], {})
            review.append({"at": int(r[0]), "id": r[1], "file": parts[-1],
                           "app": "radarr" if parts[0] == "movies" else "sonarr",
                           "title": title_of(parts),
                           "why": r[4] if len(r) > 4 and r[4] in ("zeros", "breaks") else "other",
                           "check": v.get("state", "queued"), "check_at": v.get("since", 0)})
    verified = []   # whole-file reads in 30 days and what came of them
    cutoff = time.time() - 30 * 86400
    for r in (ln.split("\t") for ln in _state_lines("cutcheck.verified")):
        if len(r) == 4 and r[0].isdigit() and int(r[0]) >= cutoff and r[1] in ("fine", "replaced", "manual", "damaged", "unclear"):
            parts = r[2].split("/library/", 1)[-1].split("/")
            verified.append({"at": int(r[0]), "result": r[1], "file": parts[-1],
                             "title": title_of(parts),
                             "seconds": int(r[3]) if r[3].isdigit() else 0})
    env = env_read()
    return jsonify(review=sorted(review, key=lambda w: -w["at"]),
                   verified=sorted(verified, key=lambda w: -w["at"]),
                   paused=replace_paused(), auto=env.get("AUTO_REPLACE", "yes") != "no",
                   reports=viewer_reports(30), reports_on=env.get("REPORTS", "no") == "yes",
                   aio=library_check(),
                   events=cutcheck_entries(30))


def replace_paused():
    """Returns "off" when the host replaces nothing on its own (lib/cutcheck.sh cut_paused), else None."""
    p = (_state_lines("cutcheck.paused") or [""])[0].strip()
    return p if p == "off" else None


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


def _state_lines(name):
    try:
        return [ln for ln in (STATE / name).read_text(errors="replace").splitlines() if ln.strip()]
    except OSError:
        return []


def replace_broken(app_name, env):
    """Files whose release AIOStreams found incomplete or gone: the release goes on the blocklist
    (marked failed, so it's never grabbed again), the file is removed, and a search starts for
    another release. 25 at a time. File ids keep this safe if Sonarr/Radarr replaced one meanwhile."""
    lib = cached("library", 600, lambda: collect_library(env))
    todo = [f for f in lib["files"] if f["app"] == app_name and f.get("usenet") and f.get("id")][:25]
    if not todo:
        return jsonify(ok=True, message="Nothing to replace.")
    blocked, search = set(), []
    for f in todo:
        if f.get("nzo") and f["nzo"] not in blocked:
            hist = get_json(app_name, f"/api/v3/history?downloadId={f['nzo']}&eventType=1&pageSize=10", env, {}) or {}
            recs = hist.get("records") or []
            if recs:
                call(app_name, f"/api/v3/history/failed/{recs[0]['id']}", env, "POST")
            blocked.add(f["nzo"])
        if app_name == "sonarr":
            eps = [e["id"] for e in get_json("sonarr", f"/api/v3/episode?episodeFileId={f['id']}", env, []) or []]
            if call("sonarr", f"/api/v3/episodefile/{f['id']}", env, "DELETE").ok:
                search += eps
        else:
            if call("radarr", f"/api/v3/moviefile/{f['id']}", env, "DELETE").ok:
                search.append(f["owner"])
    if search:
        cmd = {"name": "EpisodeSearch", "episodeIds": search} if app_name == "sonarr" else {"name": "MoviesSearch", "movieIds": search}
        call(app_name, "/api/v3/command", env, "POST", json=cmd)
    _cache.pop("library", None)
    publish({"src": app_name, "toast": None}, library=True)
    what = "episode" if app_name == "sonarr" else "movie"
    if not search:
        return jsonify(ok=False, message=f"{app_name.capitalize()} didn't take any of them. Its log says why.")
    return jsonify(ok=True, message=f"{app_name.capitalize()} is looking for a complete release of {plural(len(search), what)}.")


@bp.post("/api/library/<app_name>/<action>")
def api_library(app_name, action):
    env = env_read()
    if app_name not in ("sonarr", "radarr") or action not in ("search-missing", "upgrade-language", "replace-broken", "upgrade-hard"):
        abort(404)
    try:
        if action == "replace-broken":
            return replace_broken(app_name, env)
        if action == "upgrade-hard":
            lib = cached("library", 600, lambda: collect_library(env))
            ids = sorted({f["owner"] for f in lib["files"] if f["app"] == app_name and f.get("owner")
                          and (f.get("codec") == "AV1" or f.get("range") == "DV")})
            if not ids:
                return jsonify(ok=True, message="Nothing to look for.")
            cmd = [{"name": "SeriesSearch", "seriesId": i} for i in ids[:25]] if app_name == "sonarr" \
                else [{"name": "MoviesSearch", "movieIds": ids[:25]}]
            for c in cmd:
                call(app_name, "/api/v3/command", env, "POST", json=c)
            what = "series" if app_name == "sonarr" else "movie"
            return jsonify(ok=True, message=f"{app_name.capitalize()} is looking for better versions of {len(ids[:25])} {what}{'' if what == 'series' or len(ids) == 1 else 's'}.")
        if action == "search-missing":
            cmd = {"name": "MissingEpisodeSearch"} if app_name == "sonarr" else {"name": "MissingMoviesSearch"}
            call(app_name, "/api/v3/command", env, "POST", json=cmd).raise_for_status()
            return jsonify(ok=True, message="Search for everything missing started.")
        # titles with a file that has no audio in your language (by its tracks, else its name), 25 at a
        # time — the library Library already collected knows which (no walk through every series again)
        lib = cached("library", 600, lambda: collect_library(env))
        todo = sorted({f["owner"] for f in lib["files"] if f["app"] == app_name and f.get("owner") and not f.get("in_lang")})
        if app_name == "sonarr":
            for sid in todo[:25]:
                call("sonarr", "/api/v3/command", env, "POST", json={"name": "SeriesSearch", "seriesId": sid})
        elif todo:
            call("radarr", "/api/v3/command", env, "POST", json={"name": "MoviesSearch", "movieIds": todo[:25]})
        if not todo:
            return jsonify(ok=True, message="Everything is already in your language.")
        more = f" ({len(todo) - 25} more next time)" if len(todo) > 25 else ""
        return jsonify(ok=True, message=f"Searching {min(25, len(todo))} title(s) for a release in your language{more}.")
    except requests.RequestException:
        return jsonify(ok=False, message=f"{app_name.capitalize()} isn't answering."), 502


WINDOW_HOURS = {"24h": 24, "7d": 168, "30d": 720}


def iso_since(hours):
    return datetime.fromtimestamp(time.time() - hours * 3600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def collect_stack(env, window):
    """Everything the Stack page needs, fetched from the apps."""
    hours = WINDOW_HOURS[window]
    since = iso_since(hours)
    raw = {"window": window, "hours": hours, "now": time.time()}
    raw["requests"] = (get_json("seerr", "/api/v1/request?take=200&skip=0&sort=added&filter=all", env, {}) or {}).get("results", [])
    raw["sonarr_history"] = get_json("sonarr", f"/api/v3/history/since?date={since}&includeSeries=true&includeEpisode=true", env, []) or []
    raw["radarr_history"] = get_json("radarr", f"/api/v3/history/since?date={since}&includeMovie=true", env, []) or []
    raw["activity"] = (get_json("emby", f"/emby/System/ActivityLog/Entries?MinDate={since}&Limit=1000", env, {}) or {}).get("Items", [])
    played_ids = list({a["ItemId"] for a in raw["activity"] if a.get("ItemId") and is_play(a)})[:200]
    raw["played_items"] = []
    if played_ids:
        raw["played_items"] = (get_json("emby", "/emby/Items?Recursive=true&Fields=ProviderIds&Ids=" + ",".join(played_ids), env, {}) or {}).get("Items", [])
        series_ids = list({i["SeriesId"] for i in raw["played_items"] if i.get("SeriesId")})
        if series_ids:
            raw["played_items"] += (get_json("emby", "/emby/Items?Fields=ProviderIds&Ids=" + ",".join(series_ids), env, {}) or {}).get("Items", [])
    raw["livetv"] = live_snapshot(env)["livetv"]
    raw["indexer_hosts"] = cached("indexer-hosts", 600, lambda: indexer_hosts(env))
    raw["aio_grabs"] = cached("aio-grabs", 600, lambda: aio_grabs_by_indexer(env))
    raw["aio_stats"] = aio_get(f"/usenet/stats?window={window}", env) or {}
    raw["library"] = cached("library", 600, lambda: collect_library(env))
    raw["language"] = preferred_language(env)
    raw["no_answer"] = silent_apps()
    return raw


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
    """The library as Sonarr, Radarr and AIOStreams see it — refreshed every 10 minutes (at once
    when one of them didn't answer)."""
    files = []
    profiles = {}
    lang = preferred_language(env)
    for name in ("sonarr", "radarr"):
        for p in get_json(name, "/api/v3/qualityprofile", env, []) or []:
            profiles[(name, p["id"])] = p.get("cutoffFormatScore") or 0
    series = get_json("sonarr", "/api/v3/series", env, []) or []
    with_files = [s_ for s_ in series if (s_.get("statistics") or {}).get("episodeFileCount")]
    # Sonarr lists episode files one series at a time: ask for all of them at once
    ep_files = parallel({s_["id"]: (lambda i=s_["id"]: get_json("sonarr", f"/api/v3/episodefile?seriesId={i}", env, []) or [])
                         for s_ in with_files})
    for s_ in with_files:
        cut = profiles.get(("sonarr", s_.get("qualityProfileId")), 0)
        for f in ep_files[s_["id"]]:
            ok_, how = file_language(f, lang)
            files.append({"app": "sonarr", "title": s_.get("title"), "formats": [c.get("name") for c in f.get("customFormats") or []],
                          "in_lang": ok_, "lang_by": how, "ep": episode_code(f), "slug": s_.get("titleSlug"),
                          "id": f.get("id"), "owner": s_["id"], "from": release_of(f), "season": f.get("seasonNumber"),
                          "score": f.get("customFormatScore") or 0, "cutoff": cut, "release": f.get("sceneName") or f.get("relativePath") or "",
                          "resolution": (f.get("quality") or {}).get("quality", {}).get("resolution"), **picture_of(f)})
    movies = get_json("radarr", "/api/v3/movie", env, []) or []
    for m in movies:
        f = m.get("movieFile")
        if not f:
            continue
        ok_, how = file_language(f, lang)
        files.append({"app": "radarr", "title": m.get("title"), "formats": [c.get("name") for c in f.get("customFormats") or []],
                      "in_lang": ok_, "lang_by": how, "slug": m.get("titleSlug"),
                      "id": f.get("id"), "owner": m["id"], "from": release_of(f),
                      "score": f.get("customFormatScore") or 0, "cutoff": profiles.get(("radarr", m.get("qualityProfileId")), 0),
                      "release": f.get("sceneName") or f.get("relativePath") or "",
                      "resolution": (f.get("quality") or {}).get("quality", {}).get("resolution"), **picture_of(f)})
    # aired, monitored, no file yet
    wanted = get_json("sonarr", "/api/v3/wanted/missing?pageSize=250&monitored=true&includeSeries=true", env, {}) or {}
    missing_eps = [((r.get("series") or {}).get("title") or "?", (r.get("series") or {}).get("titleSlug"))
                   for r in wanted.get("records") or []]
    missing_movies = [(m.get("title"), m.get("titleSlug")) for m in movies
                      if m.get("monitored") and not m.get("hasFile") and m.get("isAvailable")]
    # AIOStreams' nightly check of every release it holds: complete, missing parts, or gone. Only
    # releases a library file still plays from count; older ones Sonarr/Radarr already replaced don't.
    # Matched by AIOStreams' id for the release (what the library links point at), else by name.
    plays = None
    problems, entries = {}, []
    for st in ("degraded", "failed"):
        got = aio_library(env, (st,), sort="activity", cap=1000)
        if got is None:
            problems = None
            break
        for e in got:
            hit = {"status": st, "nzo": e.get("nzoId") or e.get("nzbHash"), "used": False}
            entries.append(hit)
            for k in (e.get("nzbHash"), e.get("nzoId"), e.get("name")):
                if k:
                    problems[k] = hit
    if problems is not None:
        for f in files:
            # a file known by its link only takes that release's verdict: AIOStreams can hold a
            # failed earlier copy under the same name while the file plays a healthy one
            hit = problems.get(f["from"]) if f.get("from") else problems.get(f.get("release"))
            if hit:
                f["usenet"], f["nzo"], hit["used"] = hit["status"], hit["nzo"], True
        # releases with problems that no library file plays from any more (Sonarr/Radarr replaced them)
        plays = {"unused": sum(1 for h in entries if not h["used"])}
    return {"files": files, "series": len(with_files),
            "movies": sum(1 for m in movies if m.get("hasFile")),
            "missing": {"episodes": wanted.get("totalRecords", len(missing_eps)), "episode_titles": missing_eps,
                        "movies": len(missing_movies), "movie_titles": missing_movies[:8]},
            "plays": plays}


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

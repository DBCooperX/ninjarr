"""One title: its page (who watched it, and its story across the apps), the "Find a title" search, and posters."""
import re
import time
from urllib.parse import urlencode

import requests
from flask import Blueprint, abort, jsonify, request, send_file

import history
import story
import titles
from common import OWN, cached, call, env_read, get_json, parallel, silent_apps
from health import cutcheck_entries, library_check, release_title, viewer_reports
from stack import arr_link, src_link, ts

bp = Blueprint("titlepage", __name__)


def title_index(env):
    """Every series in Sonarr and movie in Radarr, short (dojo/titles.py)."""
    def read():
        got = parallel({"series": lambda: get_json("sonarr", "/api/v3/series", env, []),
                        "movies": lambda: get_json("radarr", "/api/v3/movie", env, [])})
        return titles.index(got["series"], got["movies"])
    return cached("titles", 120, read)


@bp.get("/api/find")
def api_find():
    """The "Find a title" search: everything Sonarr and Radarr know, and everything ever watched."""
    q = (request.args.get("q") or "").strip()[:100]
    return jsonify(ok=True, titles=titles.search(q, title_index(env_read()), history.groups()) if q else [])


@bp.get("/api/title")
def api_title():
    """A title's page, by whatever name something calls it: who watched it, and its story across Seerr,
    Sonarr or Radarr, ninjarr's checks and the viewers' reports."""
    name, live = (request.args.get("name") or "").strip()[:300], request.args.get("via") == "livetv"
    if not name:
        return jsonify(ok=False, message="No title."), 400
    if live:
        out = {"grp": name, "kind": "channel", "known": True, "links": [], "events": [], "earlier": 0}
    else:
        env = env_read()
        out = cached(f"title-{name}", 60, lambda: collect_title(env, name))
    watched = history.title(out["grp"], "livetv" if live else "usenet")
    return jsonify(ok=True, **out, watched=watched if watched and watched["totals"]["plays"] else None)


def collect_title(env, name):
    groups, idx = history.groups(), title_index(env)
    rec = titles.find(name, idx)
    own = next((g for g in groups if g["grp"] == name and g["via"] != "livetv"), None)
    movie = rec["app"] == "radarr" if rec else own["kind"] == "movie" if own else story.split_year(name)[1] is not None
    # Emby may show it in another language than Sonarr and Radarr do: the ids say it's the same one
    def in_emby(**by):
        items = (get_json("emby", "/emby/Items?" + urlencode({"Recursive": "true", "IncludeItemTypes": "Movie" if movie else "Series",
                                                               "Fields": "ProviderIds,OriginalTitle", "Limit": 20, **by}), env, {}) or {}).get("Items") or []
        return [e for e in items if (story.ids(e) & rec["ids"] if rec else story.norm(e.get("Name")) == story.norm(story.split_year(name)[0]))]
    if rec:
        main = next((i for i in rec["ids"] if i.startswith("tmdb:" if movie else "tvdb:")), "")
        emby = (in_emby(AnyProviderIdEquals=main.replace(":", ".")) if main else []) or in_emby(SearchTerm=rec["title"])
    else:
        emby = in_emby(SearchTerm=story.split_year(name)[0])
        known = set().union(*map(story.ids, emby)) if emby else set()
        rec = next((r for r in idx if (r["app"] == "radarr") == movie and r["ids"] & known), None)
    keys = {story.norm(story.split_year(name)[0])} | (rec["norms"] if rec else set()) | {story.norm(n) for e in emby for n in story.names(e)}
    keys -= {""}
    seen = own or titles.watched_as(keys, movie, groups, rec["year"] if rec else story.split_year(name)[1])
    grp = seen["grp"] if seen else titles.filed_as(rec) if rec else release_title(name)
    kind = "movie" if movie else "episode"
    hist = []
    if rec and movie:
        hist = get_json("radarr", f"/api/v3/history/movie?movieId={rec['id']}", env, []) or []
    elif rec:
        hist = get_json("sonarr", f"/api/v3/history/series?seriesId={rec['id']}&includeEpisode=true", env, []) or []
    reqs = []
    if rec:
        for r in (get_json("seerr", "/api/v1/request?take=100&skip=0&sort=added", env, {}) or {}).get("results", []):
            m = r.get("media") or {}
            if {f"tmdb:{m.get('tmdbId')}", f"tvdb:{m.get('tvdbId')}"} & rec["ids"] and (r.get("type") == "movie") == movie:
                reqs.append(r)
    # checks and reports name it by the release (often German), the library file (Sonarr's name) or Emby's title
    cut = [c for c in cutcheck_entries(365) if story.belongs(c["title"], keys) or story.belongs(c["file"], keys)]
    cut += [{"at": r["at"] or 0, "app": rec["app"] if rec else "", "by": "aiostreams", "file": r["release"],
             "state": {"done": "replaced", "failed": "manual"}.get(r["state"], "looking")}
            for r in (library_check() or {}).get("repairs", []) if story.belongs(r["name"], keys)]
    reps = [r for r in viewer_reports(365) if story.belongs(r["title"], keys) or story.belongs(r["file"], keys)]
    art, server = (emby[0].get("Id"), emby[0].get("ServerId")) if emby else (seen["art"], seen["server"]) if seen else (None, None)
    links = [arr_link(rec["app"], rec["slug"])] if rec and rec["slug"] else []
    if art:
        links.append(src_link("emby", f"/web/index.html#!/item?id={art}&serverId={server or ''}"))
    return {"grp": grp, "kind": kind, "art": art, "links": links, "known": bool(rec or emby or seen), "have": rec["have"] if rec else None,
            "no_answer": silent_apps(),
            **story.build_story(grp, kind, hist, reqs, cut, reps, history.rows(grp=grp, via="usenet") or [], ts)}


ART = OWN / "art"


@bp.get("/api/art/<item_id>")
def api_art(item_id):
    """A poster from Emby (or a user's picture), kept a week in Dojo's data folder."""
    if not re.fullmatch(r"[A-Za-z0-9]{1,64}", item_id):
        abort(404)
    kind = "user" if request.args.get("user") else "item"
    w = 300 if request.args.get("w") != "big" else 600
    f = ART / f"{kind}-{item_id}-{w}.jpg"
    try:
        if f.exists() and time.time() - f.stat().st_mtime < 7 * 86400:
            pass
        else:
            path = f"/emby/Users/{item_id}/Images/Primary" if kind == "user" else f"/emby/Items/{item_id}/Images/Primary"
            r = call("emby", f"{path}?maxWidth={w}&quality=85", env_read())
            if not r.ok or not r.headers.get("Content-Type", "").startswith("image/"):
                abort(404)
            ART.mkdir(parents=True, exist_ok=True)
            f.write_bytes(r.content)
        resp = send_file(f, mimetype="image/jpeg")
        resp.headers["Cache-Control"] = "private, max-age=86400"
        return resp
    except (OSError, requests.RequestException):
        abort(404)

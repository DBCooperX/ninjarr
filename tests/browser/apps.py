"""Stand-ins for the apps, for the browser tests: each answers the addresses Dojo and the report page
read, with a small invented library."""
import logging
import re
import struct
import threading
import time
import zlib
from datetime import datetime, timezone
from functools import lru_cache
from random import Random

from flask import Flask, Response, jsonify, request
from werkzeug.serving import make_server

NOW = time.time()
SHOWS = ["Harbour Lights", "The Ninth Orchard", "Copper Valley", "Midnight Ferry", "Paper Kingdoms", "Salt & Iron", "The Quiet Division",
         "Northbound", "Glasshouse", "Low Tide", "Second Sunrise", "Emberfall"]
FILMS = [("The Long Meridian", 2024), ("Velvet Static", 2023), ("A Map of Rain", 2025), ("Orbit Nine", 2022), ("The Clockmaker's Debt", 2024),
         ("Wolves of Aurland", 2021), ("Sundown Protocol", 2025), ("Little Atlas", 2023)]
IN_EMBY = {"Second Sunrise": "Zweiter Sonnenaufgang"}      # Emby shows this one under its German name
MISSING = 6                                                # the film that has no file yet
REQUESTS = [("movie", "The Long Meridian", 5, "guest", 60), ("tv", "Harbour Lights", 5, "guest", 40), ("movie", "A Map of Rain", 5, "admin", 30),
            ("tv", "Tidewater", 3, "guest", 9), ("tv", "Emberfall", 5, "guest", 76)]      # kind, title, Seerr's status, who, hours ago
# one title with a whole story: asked for, arrived, reported (sample.py), replaced, watched to the end. Hours ago, what, release, indexer
STORY = ("Emberfall", 7, [(75.9, "grabbed", "1080p", "Second"), (75.8, "downloadFolderImported", "1080p", ""),
                          (51.5, "grabbed", "2160p", "Sample"), (51.4, "downloadFolderImported", "2160p", "")])
VIEWER = {"Id": "a" * 32, "Name": "guest", "Policy": {"IsDisabled": False}}
VIEWER_PASSWORD = "viewer-pass"

iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
dots = lambda t: re.sub(r"[^A-Za-z0-9]+", ".", t).strip(".")
slug = lambda t: dots(t).lower().replace(".", "-")
hexid = lambda n: f"{n:032x}"


# ── Sonarr and Radarr
SERIES = [{"id": i + 1, "title": t, "titleSlug": slug(t), "qualityProfileId": 1, "tvdbId": 1000 + i, "statistics": {"episodeFileCount": 10},
           "alternateTitles": []} for i, t in enumerate(SHOWS)]


def file_of(path, release, language, height, codec="h265", hdr="HDR10"):
    return {"path": path, "relativePath": path.split("/", 4)[-1], "sceneName": release, "languages": [{"name": language}],
            "customFormats": [{"name": language}], "customFormatScore": 1200 if language == "German" else 200, "quality": {"quality": {"resolution": height}},
            "mediaInfo": {"videoCodec": codec, "videoDynamicRangeType": hdr if height == 2160 else "", "audioLanguages": "ger" if language == "German" else "eng"}}


def episode_files(sid):
    show, out = SHOWS[sid - 1], []
    for e in range(1, 11):
        dice = Random(sid * 100 + e)
        lang, height = "German" if dice.random() < .86 else "English", 2160 if dice.random() < .55 else 1080
        out.append({"id": sid * 100 + e, "seasonNumber": 1,
                    **file_of(f"/library/tv/{show}/Season 1/{show} S01E{e:02d}.mkv", f"{dots(show)}.S01E{e:02d}.{lang}.{height}p.WEB.h265-GRP", lang, height,
                              "AV1" if (sid, e) in ((3, 2), (3, 3)) else "h265")})
    return out


def movie(i, title, year):
    m = {"id": i + 1, "title": title, "titleSlug": f"{slug(title)}-{i}", "year": year, "tmdbId": 500 + i, "hasFile": i != MISSING, "monitored": True,
         "isAvailable": True, "qualityProfileId": 1, "alternateTitles": []}
    if m["hasFile"]:
        m["movieFile"] = {"id": i + 1, **file_of(f"/library/movies/{title} ({year})/{title}.mkv", f"{dots(title)}.{year}.German.2160p.WEB-GRP", "German", 2160, hdr="DV HDR10")}
    return m


MOVIES = [movie(i, t, y) for i, (t, y) in enumerate(FILMS)]


def history(app):
    """A grab every ten hours; two of them failed, the others arrived."""
    out = []
    for k in range(14):
        t, e = NOW - k * 36000 - 9000, k % 10 + 1
        if app == "sonarr":
            s = SERIES[k % (len(SERIES) - 1)]
            what = {"seriesId": s["id"], "episodeId": k, "series": s, "episode": {"id": k, "seasonNumber": 1, "episodeNumber": e, "hasFile": k != 3},
                    "sourceTitle": f"{dots(s['title'])}.S01E{e:02d}.German.2160p.WEB-GRP"}
        else:
            m = MOVIES[k % len(MOVIES)]
            what = {"movieId": m["id"], "movie": m, "sourceTitle": f"{dots(m['title'])}.{m['year']}.German.2160p-GRP"}
        what["downloadId"] = f"{app}{k}"
        out.append({**what, "id": k, "eventType": "grabbed", "date": iso(t), "data": {"indexer": ("Sample" if k % 3 else "Second") + " Indexer (Prowlarr)"}})
        out.append({**what, "id": 100 + k, "eventType": "downloadFailed", "date": iso(t + 300), "data": {"message": "Missing articles"}} if k in (3, 6) else
                   {**what, "id": 100 + k, "eventType": "downloadFolderImported", "date": iso(t + 200), "data": {}})
    if app == "sonarr":
        title, e, events = STORY
        s = SERIES[SHOWS.index(title)]
        for k, (ago, event, height, indexer) in enumerate(events):
            out.append({"id": 200 + k, "eventType": event, "date": iso(NOW - ago * 3600), "downloadId": f"story{height}", "seriesId": s["id"], "episodeId": 90, "series": s,
                        "episode": {"id": 90, "seasonNumber": 1, "episodeNumber": e, "hasFile": True}, "sourceTitle": f"{title}.S01E{e:02d}.German.{height}.WEB-GRP",
                        "data": {"indexer": f"{indexer} Indexer (Prowlarr)"} if indexer else {}})
    return out


def arr(app, path):
    end = path.split("/api/v3", 1)[-1]
    if end == "/queue":
        stuck = {"status": "completed", "trackedDownloadState": "importPending", "downloadId": "stuck1", "title": "Glasshouse.S01E03.German.2160p.WEB-GRP",
                 "statusMessages": [{"messages": ["No files found are eligible for import"]}]}
        return {"records": [stuck] if app == "sonarr" else [], "totalRecords": int(app == "sonarr")}
    if end == "/history/since":
        return history(app)
    if end.startswith("/history"):
        want = request.args.get("seriesId") or request.args.get("movieId")
        return [h for h in history(app) if str(h.get("seriesId") or h.get("movieId")) == want] if want else {"records": history(app)}
    return {"/system/status": {"version": "4.0.20"}, "/filesystem": {"directories": [], "files": []}, "/downloadclient": [{"id": 1, "name": "AIOStreams"}],
            "/downloadclient/test": {}, "/rootfolder": [{"path": "/library/" + ("tv" if app == "sonarr" else "movies"), "accessible": True}],
            "/qualityprofile": [{"id": 1, "name": "ninjarr", "cutoffFormatScore": 1200}], "/series": SERIES, "/movie": MOVIES,
            "/episodefile": episode_files(int(request.args.get("seriesId", 1))),
            "/wanted/missing": {"totalRecords": 3, "records": [{"series": SERIES[k]} for k in (6, 6, 9)]}}.get(end, [])


# ── Emby
@lru_cache
def poster(seed):
    """A PNG in two colours of its own: a sky, a sun and a hill."""
    dice = Random(seed)
    top, low, sun = ([dice.randrange(a, b) for _ in range(3)] for a, b in ((20, 70), (70, 170), (150, 230)))
    x0, r, w, h = dice.randrange(80, 220), dice.randrange(48, 80), 300, 450
    rows = bytearray()
    for y in range(h):
        sky = [a + (b - a) * y // h for a, b in zip(top, low)]
        rows.append(0)
        for x in range(w):
            rows += bytes(sun if (x - x0) ** 2 + (y - 160) ** 2 < r * r else top if abs(x - x0) < (y - 300) * 2 else sky)
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(rows), 6)) + chunk(b"IEND", b"")


def stream(n, user, device, client, item, at, paused=False, converted=None):
    media = [{"Type": "Video", "Codec": "hevc", "Height": 2160, "VideoRange": "HDR10"}, {"Type": "Audio", "Codec": "eac3", "Channels": 6, "Language": "ger", "Index": 1}]
    return {"Id": f"s{n}", "UserName": user, "UserId": f"u{n}", "DeviceName": device, "Client": client, "RemoteEndPoint": f"192.168.1.2{n}", "ServerId": "srv",
            "PlayState": {"PositionTicks": int(at * 1e7), "IsPaused": paused}, "NowPlayingItem": {**item, "MediaStreams": media}, **({"TranscodingInfo": converted} if converted else {})}


SESSIONS = [
    stream(1, "guest", "Living room TV", "Emby for Samsung", {"Id": "e11", "Name": "The Breakwater", "Type": "Episode", "SeriesName": "Harbour Lights", "SeriesId": "g1",
                                                              "ParentIndexNumber": 1, "IndexNumber": 4, "RunTimeTicks": int(3000e7), "Bitrate": 18000000}, 1300),
    stream(2, "kids", "Kids' tablet", "Emby for Android", {"Id": "m2", "Name": "Velvet Static", "ProductionYear": 2023, "Type": "Movie", "RunTimeTicks": int(6600e7), "Bitrate": 22000000},
           4100, True, {"IsVideoDirect": False, "IsAudioDirect": True, "VideoCodec": "h264", "Height": 1080, "Bitrate": 8000000, "TranscodeReasons": ["ContainerBitrateExceedsLimit"]})]
EMBY = {"Series": [{"Id": f"g{i + 1}", "Name": IN_EMBY.get(t, t), "Type": "Series", "ServerId": "srv", "ProviderIds": {"Tvdb": str(1000 + i)}} for i, t in enumerate(SHOWS)],
        "Movie": [{"Id": f"m{i + 1}", "Name": t, "ProductionYear": y, "Type": "Movie", "ServerId": "srv", "ProviderIds": {"Tmdb": str(500 + i)}} for i, (t, y) in enumerate(FILMS)]}


def emby(path):
    a = request.args
    if "/Images/" in path:
        return Response(poster(path.split("/")[3]), mimetype="image/png")
    if path == "/emby/Users/AuthenticateByName":
        ok = (request.get_json(silent=True) or {}).get("Pw") == VIEWER_PASSWORD
        return {"User": VIEWER, "AccessToken": "t" * 32} if ok else Response("no", 401)
    if re.fullmatch(r"/emby/Users/[0-9a-f]{32}", path):
        return VIEWER
    if path == "/emby/Items" and a.get("IncludeItemTypes") in EMBY and (a.get("AnyProviderIdEquals") or a.get("SearchTerm")):
        q, pid = a.get("SearchTerm", "").lower(), a.get("AnyProviderIdEquals", "").lower()
        hits = [x for x in EMBY[a["IncludeItemTypes"]] if q and q in x["Name"].lower() or pid and pid in {f"{k}.{v}".lower() for k, v in x["ProviderIds"].items()}]
        return {"Items": hits, "TotalRecordCount": len(hits)}
    if re.fullmatch(r"/emby/Users/\w+/Items/[0-9a-f]{32}", path):
        return {"Id": path.split("/")[-1], "Name": "Episode 2", "SeriesName": SHOWS[0], "Type": "Episode", "ParentIndexNumber": 1, "IndexNumber": 2,
                "Path": "/library/tv/Harbour Lights/Season 1/Harbour Lights S01E02.mkv", "RunTimeTicks": int(3000e7), "UserData": {}}
    if "/Users/" in path and "SearchTerm" in a:
        return {"Items": [{"Id": hexid(i + 1), "Name": t, "Type": "Series"} for i, t in enumerate(SHOWS) if a["SearchTerm"].lower() in t.lower()]}
    if "/Items" in path or "/Shows/" in path:
        items = [{"Id": hexid(i + 1), "Name": f"Episode {i + 2}", "SeriesName": SHOWS[i], "SeriesId": f"g{i + 1}", "Type": "Episode", "ParentIndexNumber": 1, "IndexNumber": i + 2,
                  "RunTimeTicks": int(3000e7), "UserData": {"LastPlayedDate": iso(NOW - i * 50000 - 4000), "PlaybackPositionTicks": int((900 + i * 200) * 1e7), "Played": i % 3 == 1}}
                 for i in range(6)]
        return {"Items": items, "TotalRecordCount": len(items)}
    return {"/emby/System/Info": {"Version": "4.9.1.80"}, "/emby/Sessions": SESSIONS, "/emby/Users": [], "/emby/Library/VirtualFolders": [{"Name": "Movies"}, {"Name": "TV Shows"}],
            "/emby/System/ActivityLog/Entries": {"Items": []}, "/emby/System/Configuration/encoding": {"HardwareAccelerationMode": 1}}.get(path, {})


# ── the others
def prowlarr(path):
    if path.endswith("/indexer"):
        return [{"id": 1, "name": "Sample Indexer", "indexerUrls": ["https://indexer.example.com"], "fields": []},
                {"id": 2, "name": "Second Indexer", "indexerUrls": ["https://second.example.org"], "fields": []}]
    return {"version": "2.4.0"} if path.endswith("/system/status") else []


def bazarr(path):
    return {"general": {"enabled_providers": ["podnapisi", "gestdown"]}} if path.endswith("/settings") else {"data": {"bazarr_version": "1.5.4"}}


def seerr(path):
    if path.endswith("/request"):
        return {"results": [{"id": i + 1, "type": kind, "createdAt": iso(NOW - age * 3600), "requestedBy": {"displayName": who},
                             "media": {"tmdbId": 700 + i, "tvdbId": 1000 + SHOWS.index(title) if title in SHOWS else None, "status": status, "title": None, "mediaAddedAt": iso(NOW - (age - .7) * 3600) if status == 5 else None}}
                            for i, (kind, title, status, who, age) in enumerate(REQUESTS)]}
    m = re.search(r"/(?:tv|movie)/7(\d\d)$", path)
    if m:
        return {"title": REQUESTS[int(m[1])][1]}
    return {"version": "3.0.1"} if path.endswith("/status") else {"initialized": True, "mediaServerType": 3} if path.endswith("/public") else {}


def aiostreams(path):
    if path.endswith("/library"):
        ready = [h for h in history("sonarr") if h["eventType"] == "grabbed"] if "ready" in request.args.get("states", "") else []
        items = [{"usenet": {"nzbHash": f"h{k}", "name": h["sourceTitle"], "status": "available", "nzoId": h["downloadId"], "addedAt": h["date"],
                             "nzbUrl": f"http://prowlarr:9696/{1 if k % 3 else 2}/download?x"}} for k, h in enumerate(ready)]
        return {"data": {"items": items, "total": len(items)}}
    return {"success": True, "data": {"totals": {}}}


ANSWERS = {"sonarr": lambda p: arr("sonarr", p), "radarr": lambda p: arr("radarr", p), "prowlarr": prowlarr, "bazarr": bazarr, "emby": emby, "seerr": seerr, "aiostreams": aiostreams}
ICON = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="hsl({},45%,45%)"/>'
        '<text x="12" y="17" font-family="sans-serif" font-size="14" font-weight="700" text-anchor="middle" fill="#fff">{}</text></svg>')
DOWN = set()        # apps that don't answer for now


def stand_in(name):
    app = Flask(f"sample-{name}")

    @app.route("/", defaults={"path": ""}, methods=["GET", "POST", "PUT", "DELETE"])
    @app.route("/<path:path>", methods=["GET", "POST", "PUT", "DELETE"])
    def answer(path):
        if name in DOWN:
            return Response("down", 503)
        if re.search(r"logo|icon", path):
            return Response(ICON.format(list(ANSWERS).index(name) * 51, name[0].upper()), mimetype="image/svg+xml")
        out = ANSWERS[name]("/" + path)
        return out if isinstance(out, Response) else jsonify(out)
    return app


def start():
    """Every app on a free port of its own; their addresses by name."""
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    where = {}
    for name in ANSWERS:
        s = make_server("127.0.0.1", 0, stand_in(name), threaded=True)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        where[name] = f"http://127.0.0.1:{s.server_port}"
    return where

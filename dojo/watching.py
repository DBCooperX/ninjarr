"""Watching: what's playing now and how it reaches the player (Emby's and Dispatcharr's own answers), and
the pages over the watch history, which history.py records."""
import re
import socket
import threading
import time
from collections import Counter

import requests
from flask import Blueprint, jsonify, request

import history
import sysstats
from common import APPS, STATE, T, _cache, cached, env_read, get_json, player_key, quality_dismissed, set_quality_dismissed
from health import stuck_imports
from stack import src_link, ts

bp = Blueprint("watching", __name__)

REASONS = {
    "VideoCodecNotSupported": "the device can't decode this video codec",
    "AudioCodecNotSupported": "the device can't decode this audio codec",
    "ContainerNotSupported": "the device doesn't take this file type",
    "ContainerBitrateExceedsLimit": "the bitrate is above the device's or connection's limit",
    "VideoBitrateNotSupported": "the bitrate is above the device's limit",
    "AudioBitrateNotSupported": "the audio bitrate is above the device's limit",
    "VideoRangeNotSupported": "the device can't show HDR",
    "VideoRangeTypeNotSupported": "the device can't show this kind of HDR (e.g. Dolby Vision)",
    "VideoProfileNotSupported": "the device doesn't support this video profile",
    "VideoLevelNotSupported": "the device doesn't support this video level",
    "VideoResolutionNotSupported": "the device can't show this resolution",
    "VideoFramerateNotSupported": "the device doesn't support this frame rate",
    "VideoBitDepthNotSupported": "the device doesn't support this bit depth (often 10-bit)",
    "AudioChannelsNotSupported": "more audio channels than the device takes",
    "AudioProfileNotSupported": "the device doesn't support this audio profile",
    "SubtitleCodecNotSupported": "the subtitles have to be burned into the picture",
    "AnamorphicVideoNotSupported": "the device can't play anamorphic video",
    "InterlacedVideoNotSupported": "the device can't play interlaced video",
    "DirectPlayError": "direct play failed on the device",
}


def session_info(s_):
    """One Emby playback session as Dojo shows it: who, where, what, and how it plays."""
    item = s_.get("NowPlayingItem") or {}
    name = item.get("Name", "")
    live = item.get("Type") in ("TvChannel", "Program") or item.get("ChannelType") == "TV"
    if live and (item.get("CurrentProgram") or {}).get("Name"):
        name = f"{name} — {item['CurrentProgram']['Name']}"
    if item.get("SeriesName") and not live:
        name = f"{item['SeriesName']} S{item.get('ParentIndexNumber', 0):02d}E{item.get('IndexNumber', 0):02d} — {name}"
    video = next((m for m in item.get("MediaStreams") or [] if m.get("Type") == "Video"), {})
    src = []
    if video.get("Codec"):
        src.append(video["Codec"].upper().replace("H264", "H.264"))
    rng = video.get("VideoRangeType") or video.get("VideoRange") or ""
    if rng and rng.upper() not in ("SDR", ""):
        src.append("Dolby Vision" if "DOVI" in rng.upper() or "DOLBY" in rng.upper() else "HDR")
    if video.get("Height"):
        src.append(res_label(video["Height"]))        # the same labels as the watch history
    tc = s_.get("TranscodingInfo") or {}
    if not tc:
        how = "direct play"
    elif tc.get("IsVideoDirect", False) and tc.get("IsAudioDirect", False):
        how = "direct stream"
    elif tc.get("IsVideoDirect", False):
        how = "audio transcoding"
    else:
        how = "transcoding"
    reasons = [REASONS.get(r, re.sub(r"(?<!^)(?=[A-Z])", " ", r).lower()) for r in tc.get("TranscodeReasons") or []]
    bitrate = tc.get("Bitrate") or item.get("Bitrate")
    return {"user": s_.get("UserName", ""), "device": s_.get("DeviceName") or s_.get("Client", ""), "client": s_.get("Client", ""),
            "title": name, "source": " ".join(src), "how": how, "reasons": reasons,
            "via": "dispatcharr" if live else "aiostreams",
            "mbps": round(bitrate / 1e6, 1) if bitrate else None,
            "hw": bool(tc.get("VideoDecoderIsHardware") or tc.get("VideoEncoderIsHardware")) if how == "transcoding" else None,
            "paused": (s_.get("PlayState") or {}).get("IsPaused", False),
            "link": src_link("emby", f"/web/index.html#!/item?id={item['Id']}&serverId={s_.get('ServerId', '')}") if item.get("Id") else None}


def short_app(ua):
    """A player's name from its user agent: 'Emby', 'TiviMate', 'VLC', …"""
    ua = ua or ""
    for name in ("Emby", "TiviMate", "VLC", "Kodi", "IPTVnator", "Channels", "ffmpeg", "Lavf", "Chrome", "Safari", "Firefox"):
        if name.lower() in ua.lower():
            return {"Lavf": "ffmpeg"}.get(name, name)
    return (ua.split("/")[0].strip() or "a player")[:24]


def dispatcharr_status(env):
    """Live TV through Dispatcharr right now: channels, who watches them, and how many of each
    IPTV login's connections are in use. Needs DISPATCHARR_API_KEY (Settings → Live TV)."""
    if env.get("IPTV") != "yes":
        return None
    key = env.get("DISPATCHARR_API_KEY", "")
    if not key:
        return {"ok": False, "reason": "no-key"}
    h = {"X-API-Key": key}
    try:
        st = requests.get(APPS["dispatcharr"] + "/proxy/ts/status", headers=h, timeout=T)
        if st.status_code in (401, 403):
            return {"ok": False, "reason": "rejected"}
        st.raise_for_status()
        accounts = cached("dispatcharr-accounts", 300, lambda: requests.get(
            APPS["dispatcharr"] + "/api/m3u/accounts/", headers=h, timeout=T).json())
    except (requests.RequestException, ValueError):
        return {"ok": False, "reason": "down"}
    profiles = {}
    for acc in accounts if isinstance(accounts, list) else []:
        for pr in acc.get("profiles") or []:
            label = acc.get("name", "?") if len(acc.get("profiles") or []) == 1 else f"{acc.get('name', '?')} · {pr.get('name', '')}"
            profiles[pr.get("id")] = {"name": label, "max": pr.get("max_streams") or acc.get("max_streams") or 0,
                                      "active": acc.get("is_active", True) and pr.get("is_active", True), "used": 0}
    channels = []
    for c in (st.json() or {}).get("channels") or []:
        pid = c.get("m3u_profile_id")
        if pid in profiles:
            profiles[pid]["used"] += 1
        channels.append({
            "name": c.get("channel_name") or c.get("stream_name") or "a channel",
            "watchers": [{"app": short_app(x.get("user_agent")), "ip": x.get("ip_address", "")} for x in c.get("clients") or []],
            "clients": c.get("client_count", 0),
            "kbps": round(c["avg_bitrate_kbps"]) if c.get("avg_bitrate_kbps") else None,
            "quality": " ".join(x for x in (c.get("resolution") or "", (c.get("video_codec") or "").upper()) if x),
            "login": (profiles.get(pid) or {}).get("name"),
            "healthy": c.get("healthy", True),
            "minutes": round((c.get("uptime") or 0) / 60),
        })
    logins = [p for p in profiles.values() if p["active"] and p["name"] != "custom"]
    return {"ok": True, "channels": channels, "logins": logins}


def res_label(h):
    if not h:
        return None
    return "2160p" if h > 1600 else "1440p" if h > 1200 else "1080p" if h > 900 else "720p" if h > 600 else "576p" if h > 500 else "480p" if h > 400 else "SD"


def play_details(x):
    """The technical side of one Emby session: what the file is, what reaches the screen."""
    item = x.get("NowPlayingItem") or {}
    ps = x.get("PlayState") or {}
    tc = x.get("TranscodingInfo") or {}
    streams = item.get("MediaStreams") or []
    video = next((m for m in streams if m.get("Type") == "Video"), {})
    audio = next((m for m in streams if m.get("Type") == "Audio" and m.get("Index") == ps.get("AudioStreamIndex")), None) \
        or next((m for m in streams if m.get("Type") == "Audio"), {})
    sub = next((m for m in streams if m.get("Type") == "Subtitle" and m.get("Index") == ps.get("SubtitleStreamIndex")), None) \
        if (ps.get("SubtitleStreamIndex") or -1) >= 0 else None
    codec = (video.get("Codec") or "").upper().replace("H264", "H.264").replace("H265", "HEVC")
    rng = video.get("VideoRangeType") or video.get("VideoRange") or ""
    hdr = "Dolby Vision" if "DOVI" in rng.upper() or "DOLBY" in rng.upper() or rng.upper().startswith("DV") else \
          ("HDR10+" if "10+" in rng or "PLUS" in rng.upper() else "HDR10" if "HDR" in rng.upper() else "HLG" if "HLG" in rng.upper() else None)
    video_tc = tc and not tc.get("IsVideoDirect", False)
    bitrate = tc.get("Bitrate") or item.get("Bitrate")
    a_txt = " ".join(str(v) for v in ((audio.get("Codec") or "").upper(),
                                      {1: "mono", 2: "stereo", 6: "5.1", 8: "7.1"}.get(audio.get("Channels"), ""),
                                      audio.get("Language") or "") if v)
    if tc and not tc.get("IsAudioDirect", True) and tc.get("AudioCodec"):
        a_txt += f" → {tc['AudioCodec'].upper()}"
    s_txt = None
    if sub:
        s_txt = (sub.get("Language") or sub.get("DisplayTitle") or "on") + (" · burned in" if any("Subtitle" in r for r in tc.get("TranscodeReasons") or []) else "")
    return {"src_res": res_label(video.get("Height")), "src_codec": codec or None, "src_hdr": hdr,
            "stream_res": res_label(tc.get("Height")) if video_tc and tc.get("Height") else res_label(video.get("Height")),
            "stream_codec": (tc.get("VideoCodec") or "").upper() if video_tc else (codec or None),
            "bitrate": round(bitrate / 1000) if bitrate else None, "audio": a_txt or None, "subtitles": s_txt}


# What's playing, as last seen: the recorder refreshes it every few seconds, and every page reads it
# from here instead of asking Emby and Dispatcharr again. Older than LIVE_MAX, it's fetched afresh.
_live = {"t": 0.0, "sessions": [], "livetv": None, "playing": []}
_live_fetch = threading.Lock()
LIVE_MAX = 8


def live_snapshot(env=None, force=False):
    if not force and time.time() - _live["t"] <= LIVE_MAX:
        return _live
    # one refresh at a time; meanwhile a page gets the last look rather than waiting on a slow Emby
    if not _live_fetch.acquire(blocking=force or _live["t"] == 0):
        return _live
    try:
        if force or time.time() - _live["t"] > LIVE_MAX:
            env = env or env_read()
            sessions = get_json("emby", "/emby/Sessions", env, []) or []
            lt = dispatcharr_status(env)
            _live.update(sessions=sessions, livetv=lt, playing=playing_from(sessions, lt), t=time.time())
    finally:
        _live_fetch.release()
    return _live


def now_playing():
    """What's playing right now, for the history (see playing_from)."""
    return live_snapshot()["playing"]


def playing_from(sessions, lt):
    """Emby's sessions, plus Dispatcharr's own viewers (an IPTV app straight on Dispatcharr) — not
    the stream Emby itself pulls from Dispatcharr."""
    out = []
    for x in sessions:
        item = x.get("NowPlayingItem")
        if not item:
            continue
        info = session_info(x)
        live = info["via"] == "dispatcharr"
        kind = "channel" if live else {"Episode": "episode", "Movie": "movie"}.get(item.get("Type"), "other")
        grp = item.get("Name") if live else item.get("SeriesName") or item.get("Name")
        if kind == "movie" and item.get("ProductionYear"):
            grp = f"{grp} ({item['ProductionYear']})"
        ps = x.get("PlayState") or {}
        out.append({"key": f"emby:{x.get('Id')}:{item.get('Id')}", "paused": ps.get("IsPaused", False),
                    "user": x.get("UserName") or "?", "user_id": x.get("UserId"), "device": x.get("DeviceName") or "",
                    "client": x.get("Client") or "", "app_version": x.get("ApplicationVersion"), "ip": x.get("RemoteEndPoint"),
                    "via": "livetv" if live else "usenet", "kind": kind, "title": info["title"], "grp": grp,
                    "item_id": item.get("Id"), "group_id": item.get("SeriesId"), "server_id": x.get("ServerId"),
                    "season": item.get("ParentIndexNumber") if kind == "episode" else None,
                    "episode": item.get("IndexNumber") if kind == "episode" else None, "year": item.get("ProductionYear"),
                    "login": None, "method": info["how"], "reasons": "; ".join(info["reasons"]), "source": info["source"],
                    "position": (ps.get("PositionTicks") or 0) / 1e7 or None, "runtime": (item.get("RunTimeTicks") or 0) / 1e7 or None,
                    **play_details(x)})
    if lt and lt.get("ok"):
        try:
            emby_ip = socket.gethostbyname("emby")
        except OSError:
            emby_ip = None
        for c in lt["channels"]:
            for w in c["watchers"]:
                if w["ip"] == emby_ip or w["app"] in ("Emby", "ffmpeg"):
                    continue
                out.append({"key": f"disp:{c['name']}:{w['ip']}:{w['app']}", "paused": False, "user": w["app"],
                            "device": w["ip"], "client": w["app"], "ip": w["ip"], "via": "livetv", "kind": "channel",
                            "title": c["name"], "grp": c["name"], "login": c.get("login"), "method": "direct play", "reasons": "",
                            "source": c.get("quality"), "bitrate": c.get("kbps"),
                            "src_res": res_label(int(c["quality"].split("x")[1].split()[0])) if "x" in (c.get("quality") or "") else None})
    return out


PLAY_START = re.compile(r"^(?P<user>.+?) (?:is playing|started playing|is now playing) (?P<what>.+?)(?: on (?P<dev>[^,]+))?$", re.I)
PLAY_STOP = re.compile(r"^(?P<user>.+?) (?:has finished playing|stopped playing|has stopped playing|finished playing) (?P<what>.+?)(?: on (?P<dev>[^,]+))?$", re.I)


def emby_log_plays():
    """Plays Emby's activity log still remembers (usually the last weeks): each start paired with
    its stop. No pauses or stream details there, so these count as approximate."""
    env = env_read()
    log = get_json("emby", "/emby/System/ActivityLog/Entries?StartIndex=0&Limit=20000", env, None)
    if log is None:
        raise RuntimeError("Emby isn't answering")
    entries = sorted(log.get("Items") or [], key=lambda e: ts(e.get("Date")))
    users = {(u.get("Name") or "").lower(): u.get("Id") for u in get_json("emby", "/emby/Users", env, []) or []}
    opened, pairs = {}, []
    for e in entries:
        typ = (e.get("Type") or "").lower()
        name = e.get("Name") or ""
        if not e.get("ItemId") or "playback" not in typ and "videoplayback" not in typ and "audioplayback" not in typ:
            continue
        stop = "stop" in typ
        m = (PLAY_STOP if stop else PLAY_START).match(name)
        if not m:
            continue
        key = (m.group("user").lower(), e["ItemId"])
        if not stop:
            opened[key] = (e, m)
        elif key in opened:
            (se, sm), t1 = opened.pop(key), ts(e.get("Date"))
            pairs.append((se, sm, t1))
    ids = sorted({se["ItemId"] for se, _, _ in pairs})
    items = {}
    for i in range(0, len(ids), 100):
        js = get_json("emby", "/emby/Items?Ids=" + ",".join(ids[i:i + 100]) + "&Fields=ProductionYear,RunTimeTicks", env, {}) or {}
        items.update({it["Id"]: it for it in js.get("Items") or []})
    server = (get_json("emby", "/emby/System/Info", env, {}) or {}).get("Id")
    # Emby makes a channel anew when the channel list is refreshed, so the log's old channel ids are
    # gone: today's channel names tell such a play apart from a film
    channels = {history._norm(c.get("Name")) for c in
                (get_json("emby", "/emby/LiveTv/Channels?Limit=5000", env, {}) or {}).get("Items") or []}
    out = []
    for se, sm, t1 in pairs:
        it = items.get(se["ItemId"]) or {}
        t0 = ts(se.get("Date"))
        runtime = (it.get("RunTimeTicks") or 0) / 1e7 or None
        watched = max(0.0, t1 - t0)
        if runtime:
            watched = min(watched, runtime * 1.1)
        typ = it.get("Type")
        live = typ in ("TvChannel", "Program")
        kind = "channel" if live else {"Episode": "episode", "Movie": "movie"}.get(typ, "other")
        grp = it.get("SeriesName") or it.get("Name") or sm.group("what")
        if kind == "movie" and it.get("ProductionYear"):
            grp = f"{grp} ({it['ProductionYear']})"
        if kind == "episode":
            title_ = f"{it.get('SeriesName')} S{it.get('ParentIndexNumber', 0):02d}E{it.get('IndexNumber', 0):02d} — {it.get('Name')}"
        else:
            title_ = it.get("Name") or sm.group("what")
        guess = None if it else history.describe_text(sm.group("what"), channels)   # the item is gone from Emby: read the log's text
        if guess:
            kind, live, grp, title_ = guess["kind"], guess["via"] == "livetv", guess["grp"], guess["title"]
        out.append({"id": f"log-{se.get('Id')}", "user": sm.group("user"), "user_id": users.get(sm.group("user").lower()),
                    "device": (sm.group("dev") or "").strip(), "client": (sm.group("dev") or "").strip(),
                    "via": "livetv" if live else "usenet", "kind": kind, "title": title_, "grp": grp,
                    "item_id": se["ItemId"], "group_id": it.get("SeriesId"), "server_id": server,
                    "season": (guess or {}).get("season") or (it.get("ParentIndexNumber") if kind == "episode" else None),
                    "episode": (guess or {}).get("episode") or (it.get("IndexNumber") if kind == "episode" else None), "year": it.get("ProductionYear"),
                    "started": t0, "last": t1, "watched": watched, "paused": None,
                    "position": watched if runtime else None, "runtime": runtime})
    return out


def preferred_language(env):
    """The audio language to prefer, or "" when it's set to none."""
    lang = env.get("PREFERRED_LANGUAGE", "German")
    return "" if lang.lower() == "none" else lang


def seerr_title(kind, tmdb, env, fallback=None):
    """Seerr's request lists carry no titles: look one up, once a day per title."""
    if not tmdb:
        return fallback if fallback is not None else "?"
    det = cached(f"seerr-title-{kind}-{tmdb}", 86400,
                 lambda: get_json("seerr", f"/api/v1/{'tv' if kind == 'tv' else 'movie'}/{tmdb}", env, {}) or {})
    return det.get("title") or det.get("name") or (fallback if fallback is not None else f"TMDB {tmdb}")


def requests_by(env, user=None):
    """Seerr requests (everyone's, or one person's) with their titles and whether they're in the library."""
    out = []
    for r in (get_json("seerr", "/api/v1/request?take=200&skip=0&sort=added&filter=all", env, {}) or {}).get("results", []):
        m = r.get("media") or {}
        by = r.get("requestedBy") or {}
        names = {(by.get(k) or "").lower() for k in ("displayName", "username", "jellyfinUsername")} - {""}
        if user and user.lower() not in names:
            continue
        title_ = m.get("title") or m.get("name") or seerr_title(r.get("type"), m.get("tmdbId"), env, fallback="")
        if title_:
            out.append({"title": title_, "by": by.get("displayName", ""), "when": ts(r.get("createdAt")), "added": ts(m.get("mediaAddedAt")),
                        "ready": m.get("status") in (4, 5), "emby_id": m.get("jellyfinMediaId") or m.get("jellyfinMediaId4k"),
                        "link": src_link("seerr", f"/{'tv' if r.get('type') == 'tv' else 'movie'}/{m.get('tmdbId')}") if m.get("tmdbId") else None})
    return out


def norm_title(t):
    """For matching Seerr's title with Emby's: no year in brackets, "&" is "and", no punctuation."""
    t = re.sub(r"\s*\(\d{4}\)\s*$", "", (t or "").lower()).replace("&", " and ")
    return re.sub(r"[\W_]+", " ", t).strip()


def request_watched(x, titles, ids):
    """A request counts as watched once its Emby item (or series) is in Dojo's history, or a title
    there matches after normalising."""
    if x.get("emby_id") and x["emby_id"] in ids:
        return True
    t = norm_title(x["title"])
    return bool(t and any(g == t or g.startswith(t + " ") for g in titles))


def seen_sets(user=None):
    return {norm_title(g) for g in (history.watched_groups(user) or set())}, history.watched_ids(user) or set()


WINDOWS = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "90d": 90 * 86400}


@bp.get("/api/watching")
def api_watching():
    window = request.args.get("window", "7d")
    start = (history.since() or time.time()) if window == "all" else time.time() - WINDOWS.get(window, 7 * 86400)
    st = history.overview(start)
    if st is None:
        return jsonify(ok=False, message="Dojo can't write its data folder, so there's no watch history.")
    gone = quality_dismissed()
    capped = (history.capped(start) or {}).get("players") or []
    quality = [{**p, "key": player_key(p), "dismissed": player_key(p) in gone} for p in capped]
    return jsonify(ok=True, window=window, quality=quality, **st)


@bp.post("/api/quality/dismiss")
def api_quality_dismiss():
    """Leave a player out of the quality note (a TV you can't change), or bring it back."""
    body = request.get_json(silent=True) or {}
    key = str(body.get("key", ""))
    if not key.strip("|") or len(key) > 300 or "\n" in key:
        return jsonify(ok=False, message="Pick a player."), 400
    try:
        set_quality_dismissed(key, bool(body.get("dismissed", True)))
    except OSError:
        return jsonify(ok=False, message="Dojo can't write its data folder."), 500
    _cache.pop("health", None)
    return jsonify(ok=True)


@bp.get("/api/home")
def api_home():
    env = env_read()
    now = []
    for p in now_playing():
        pct = round(100 * p["position"] / p["runtime"]) if p.get("position") and p.get("runtime") else None
        now.append({k: p.get(k) for k in ("user", "user_id", "title", "grp", "kind", "via", "device", "client", "method", "paused")}
                   | {"art": p.get("group_id") or p.get("item_id"), "pct": pct})
    t = history.totals(time.time() - 7 * 86400) or {}
    return jsonify(now=now,
                   stuck=cached("stuck-imports", 20, lambda: stuck_imports(env)),
                   week={"hours": t.get("hours"), "plays": t.get("plays"), "viewers": t.get("viewers"), "titles": t.get("titles")},
                   traffic=sysstats.today_traffic(STATE))


@bp.get("/api/watching/history")
def api_watching_history():
    a = request.args
    kind = a.get("kind") or None
    via = "livetv" if kind == "channel" else None
    res = history.page(page=int(a.get("page") or 1), size=min(100, int(a.get("size") or 25)), user=a.get("user") or None,
                       kind=kind, via=via, grp=a.get("grp") or None, q=(a.get("q") or "").strip() or None,
                       why=a.get("why") or None)
    if res is None:
        return jsonify(ok=False, message="Dojo can't write its data folder, so there's no watch history.")
    return jsonify(ok=True, **res)


@bp.get("/api/watching/person")
def api_watching_person():
    user = request.args.get("user") or ""
    p = history.person(user)
    if p is None:
        return jsonify(ok=False, message="No watch history.")
    window = request.args.get("window", "30d")
    start = (history.since() or time.time()) if window == "all" else time.time() - WINDOWS.get(window, 30 * 86400)
    rows_ = history.rows(since=start, user=user) or []
    heat = [[0.0] * 24 for _ in range(7)]
    for r in rows_:
        lt = time.localtime(r["started"])
        heat[lt.tm_wday][lt.tm_hour] += r["watched"] / 60
    groups = Counter()
    for r in rows_:
        groups[(r["grp"], r["via"], r["group_id"] or r["item_id"], r["server_id"])] += r["watched"]
    env = env_read()
    titles, ids = seen_sets(user)
    reqs = requests_by(env, user)
    for x in reqs:   # this person's own plays only (Emby's played marks don't say who)
        x["watched"] = x["ready"] and request_watched(x, titles, ids)
    trans = sum(r["watched"] for r in rows_ if r["method"] in ("transcoding", "audio transcoding"))
    tot = sum(r["watched"] for r in rows_)
    vod = [r for r in rows_ if r["via"] != "livetv" and r["runtime"]]
    p.update(window=window, heat=[[round(m) for m in d] for d in heat],
             totals={"plays": len(rows_), "hours": round(tot / 3600, 1), "titles": len({r["grp"] for r in rows_})},

             top=[{"name": g, "via": v, "art": art, "server": srv, "hours": round(w / 3600, 1)} for (g, v, art, srv), w in groups.most_common(8)],
             finished_pct=round(100 * sum(1 for r in vod if history.done(r)) / len(vod)) if vod else None,
             transcode_pct=round(100 * trans / tot) if tot else 0,
             requests={"n": len(reqs), "ready": sum(1 for x in reqs if x["ready"]), "watched": sum(1 for x in reqs if x["watched"]), "latest": reqs[:8]})
    return jsonify(ok=True, **p)

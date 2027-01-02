"""Watching: what's playing now and how it reaches the player (Emby's and Dispatcharr's own answers), and
the pages over the watch history, which history.py records."""
import re
import socket
import threading
import time

import requests
from flask import Blueprint, jsonify, request

import history
import web
from common import APPS, T, _cache, cached, env_read, get_json, player_key, quality_dismissed, set_quality_dismissed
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


def what_plays(item):
    """What an Emby item is, the way the history files it: kind, name, and the series, movie or channel it adds up under."""
    live = item.get("Type") in ("TvChannel", "Program") or item.get("ChannelType") == "TV"
    kind = "channel" if live else {"Episode": "episode", "Movie": "movie"}.get(item.get("Type"), "other")
    name, series = item.get("Name") or "", None if live else item.get("SeriesName")
    season, episode, year = item.get("ParentIndexNumber"), item.get("IndexNumber"), item.get("ProductionYear")
    programme = (item.get("CurrentProgram") or {}).get("Name") if live else None
    return {"kind": kind, "via": "livetv" if live else "usenet",
            "title": f"{series} S{season or 0:02d}E{episode or 0:02d} — {name}" if series else f"{name} — {programme}" if programme else name,
            "grp": series or (f"{name} ({year})" if kind == "movie" and year else name),
            "item_id": item.get("Id"), "group_id": item.get("SeriesId"), "year": year,
            "season": season if kind == "episode" else None, "episode": episode if kind == "episode" else None}


def how_it_plays(tc):
    """(the method, why) from a session's TranscodingInfo; nothing in there means the player takes the file as it is."""
    if not tc:
        return "direct play", ""
    how = "transcoding" if not tc.get("IsVideoDirect") else "direct stream" if tc.get("IsAudioDirect") else "audio transcoding"
    return how, "; ".join(REASONS.get(r, re.sub(r"(?<!^)(?=[A-Z])", " ", r).lower()) for r in tc.get("TranscodeReasons") or [])


def short_app(ua):
    """A player's name from its user agent: 'Emby', 'TiviMate', 'VLC', …"""
    ua = ua or ""
    for name in ("Emby", "TiviMate", "VLC", "Kodi", "IPTVnator", "Channels", "ffmpeg", "Lavf", "Chrome", "Safari", "Firefox"):
        if name.lower() in ua.lower():
            return {"Lavf": "ffmpeg"}.get(name, name)
    return (ua.split("/")[0].strip() or "a player")[:24]


def dispatcharr_status(env):
    """Live TV through Dispatcharr right now: the channels that run and who watches them. Needs
    DISPATCHARR_API_KEY (Settings → Live TV); without an answer "reason" says what's wrong."""
    if env.get("IPTV") != "yes":
        return None
    key = env.get("DISPATCHARR_API_KEY", "")
    if not key:
        return {"ok": False, "reason": "no-key"}
    ask = lambda path: requests.get(APPS["dispatcharr"] + path, headers={"X-API-Key": key}, timeout=T)
    try:
        st = ask("/proxy/ts/status")
        if st.status_code in (401, 403):
            return {"ok": False, "reason": "rejected"}
        st.raise_for_status()
        running = (st.json() or {}).get("channels") or []
        accounts = cached("dispatcharr-accounts", 300, lambda: ask("/api/m3u/accounts/").json())
    except (requests.RequestException, ValueError):
        return {"ok": False, "reason": "down"}
    logins = {}         # an IPTV login by its profile's number
    for acc in accounts if isinstance(accounts, list) else []:
        profiles = acc.get("profiles") or []
        for pr in profiles:
            logins[pr.get("id")] = acc.get("name", "?") + (f" · {pr.get('name', '')}" if len(profiles) > 1 else "")
    return {"ok": True, "channels": [{
        "name": c.get("channel_name") or c.get("stream_name") or "a channel",
        "watchers": [{"app": short_app(x.get("user_agent")), "ip": x.get("ip_address", "")} for x in c.get("clients") or []],
        "kbps": round(c["avg_bitrate_kbps"]) if c.get("avg_bitrate_kbps") else None,
        "height": int(size[1]) if (size := re.match(r"^(?:\d+)x(\d+)", c.get("resolution") or "")) else None,
        "login": logins.get(c.get("m3u_profile_id"))} for c in running]}


def res_label(h):
    if not h:
        return None
    return "2160p" if h > 1600 else "1440p" if h > 1200 else "1080p" if h > 900 else "720p" if h > 600 else "576p" if h > 500 else "480p" if h > 400 else "SD"


def hdr_label(video):
    """Dolby Vision, HDR10+, HDR10, HLG, or None for a picture without HDR, from Emby's video stream."""
    rng = (video.get("VideoRangeType") or video.get("VideoRange") or "").upper()
    return ("Dolby Vision" if "DOVI" in rng or "DOLBY" in rng or rng.startswith("DV") else "HDR10+" if "10+" in rng or "PLUS" in rng
            else "HDR10" if "HDR" in rng else "HLG" if "HLG" in rng else None)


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
    return {"src_res": res_label(video.get("Height")), "src_codec": codec or None, "src_hdr": hdr_label(video),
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
        ps, (how, why) = x.get("PlayState") or {}, how_it_plays(x.get("TranscodingInfo") or {})
        out.append({"key": f"emby:{x.get('Id')}:{item.get('Id')}", "paused": ps.get("IsPaused", False),
                    "user": x.get("UserName") or "?", "user_id": x.get("UserId"), "device": x.get("DeviceName") or "",
                    "client": x.get("Client") or "", "app_version": x.get("ApplicationVersion"), "ip": x.get("RemoteEndPoint"),
                    "server_id": x.get("ServerId"), "method": how, "reasons": why,
                    "position": (ps.get("PositionTicks") or 0) / 1e7 or None, "runtime": (item.get("RunTimeTicks") or 0) / 1e7 or None,
                    **what_plays(item), **play_details(x)})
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
                            "title": c["name"], "grp": c["name"], "login": c["login"], "method": "direct play", "reasons": "",
                            "bitrate": c["kbps"], "src_res": res_label(c["height"])})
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
        if not e.get("ItemId") or "playback" not in typ:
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
        what = what_plays(it)
        if not it:          # the item is gone from Emby: read the log's text
            text = sm.group("what")
            what.update({"title": text, "grp": text, "item_id": se["ItemId"]} | (history.describe_text(text, channels) or {}))
        player = (sm.group("dev") or "").strip()
        out.append({"id": f"log-{se.get('Id')}", "user": sm.group("user"), "user_id": users.get(sm.group("user").lower()),
                    "device": player, "client": player, "server_id": server, **what, "started": t0, "last": t1, "watched": watched, "paused": None,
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
    return {norm_title(g) for g in history.watched_groups(user)}, history.watched_ids(user)


WINDOWS = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "90d": 90 * 86400}
NO_HISTORY = {"ok": False, "message": "Dojo can't write its data folder, so there's no watch history."}


def window_start():
    """When the period picked on the page began ("all": with the first play known)."""
    window = request.args.get("window")
    return (history.since() or time.time()) if window == "all" else time.time() - WINDOWS.get(window, WINDOWS["7d"])


@bp.get("/api/watching")
def api_watching():
    start = window_start()
    st = history.overview(start)
    if st is None:
        return jsonify(NO_HISTORY)
    gone = quality_dismissed()
    return jsonify(ok=True, **st, quality=[{**p, "key": player_key(p), "dismissed": player_key(p) in gone} for p in history.capped(start)["players"]])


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
    return jsonify(now=now, stuck=cached("stuck-imports", 20, lambda: stuck_imports(env)), week=history.totals(time.time() - 7 * 86400) or {})


@bp.get("/api/watching/history")
def api_watching_history():
    a = {k: (request.args.get(k) or "").strip() or None for k in ("user", "kind", "grp", "q", "why")}
    res = history.page(page=web.number("page", 1), size=min(100, web.number("size", 25)), via="livetv" if a["kind"] == "channel" else None, **a)
    return jsonify(NO_HISTORY if res is None else {"ok": True, **res})


@bp.get("/api/watching/person")
def api_watching_person():
    user = request.args.get("user") or ""
    p = history.person(user, window_start())
    if p is None:
        return jsonify(NO_HISTORY)
    titles, ids = seen_sets(user)
    reqs = requests_by(env_read(), user)
    for x in reqs:   # this person's own plays only (Emby's played marks don't say who)
        x["watched"] = x["ready"] and request_watched(x, titles, ids)
    return jsonify(ok=True, **p, requests={"n": len(reqs), "ready": sum(x["ready"] for x in reqs), "watched": sum(x["watched"] for x in reqs), "latest": reqs[:8]})

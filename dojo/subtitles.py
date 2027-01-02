"""Text subtitles first: when Emby has to burn a picture subtitle (PGS from Blu-rays, VobSub from DVDs)
into the video, because the player can't draw it itself, the whole picture gets converted, and HDR is
lost on the way. A text subtitle (SRT) in the same language is drawn by the player over the untouched
picture. So when a player starts burning in a picture subtitle and the title has a text one that says
the same thing (same language, forced only when the picture one is forced only), Dojo switches that
player to it. With no such text subtitle the picture one stays.

Each play is switched at most once: a viewer who picks the picture subtitle again keeps it.
switched = the player was started again where it was, with the text subtitle.
Switches are kept in subtitles.tsv in Dojo's own folder (30 days)."""
import time

import requests

from common import APPS, OWN, key_for

PICTURE = {"pgssub", "pgs", "hdmv_pgs_subtitle", "dvdsub", "dvd_subtitle", "vobsub", "dvbsub", "dvb_subtitle"}
TEXT = {"srt", "subrip", "webvtt", "vtt"}
LOG = OWN / "subtitles.tsv"
KEEP_DAYS = 30

# the same language under its other codes (ISO 639-1, and 639-2 B/T) → one code
_LANG = {"de": "ger", "deu": "ger", "en": "eng", "fr": "fre", "fra": "fre", "es": "spa", "it": "ita", "nl": "dut", "nld": "dut",
         "pt": "por", "ru": "rus", "pl": "pol", "cs": "cze", "ces": "cze", "sv": "swe", "da": "dan", "no": "nor", "nb": "nor",
         "nob": "nor", "fi": "fin", "tr": "tur", "ja": "jpn", "ko": "kor", "zh": "chi", "zho": "chi", "ar": "ara", "el": "gre",
         "ell": "gre", "hu": "hun", "ro": "rum", "ron": "rum", "he": "heb", "hi": "hin", "uk": "ukr", "hr": "hrv", "sr": "srp"}

_done = {}      # (session, item) → when it was handled: each play is switched once


def lang(code):
    c = (code or "").strip().lower()
    return _LANG.get(c, c) if c and c not in ("und", "unk", "mis", "zxx") else ""


def forced(s):
    return bool(s.get("IsForced")) or "forced" in (s.get("Title") or s.get("DisplayTitle") or "").lower()


def burned_in(x):
    return any("Subtitle" in r for r in (x.get("TranscodingInfo") or {}).get("TranscodeReasons") or [])


def text_for(pic, streams):
    """The text subtitle that can stand in for this picture subtitle, or None: same language, forced
    when it is forced (a full subtitle would show every line), hearing-impaired ones last."""
    want = lang(pic.get("Language"))
    if not want:
        return None
    fits = [s for s in streams if s.get("Type") == "Subtitle" and (s.get("Codec") or "").lower() in TEXT
            and lang(s.get("Language")) == want and forced(s) == forced(pic)]
    fits.sort(key=lambda s: (bool(s.get("IsHearingImpaired")) != bool(pic.get("IsHearingImpaired")), s.get("Index", 0)))
    return fits[0] if fits else None


def plan(x):
    """What to do with one Emby session: None, or (picture subtitle, text subtitle)."""
    item = x.get("NowPlayingItem") or {}
    ps = x.get("PlayState") or {}
    idx = ps.get("SubtitleStreamIndex")
    if not item.get("Id") or idx is None or idx < 0 or not burned_in(x):
        return None
    streams = item.get("MediaStreams") or []
    pic = next((s for s in streams if s.get("Type") == "Subtitle" and s.get("Index") == idx), None)
    if not pic or (pic.get("Codec") or "").lower() not in PICTURE:
        return None
    txt = text_for(pic, streams)
    return (pic, txt) if txt else None


def restart(x, index, env):
    """The same title started again on that player where it is, with subtitle `index`: Emby then
    builds the stream with the text subtitle itself."""
    ps = x.get("PlayState") or {}
    q = {"ItemIds": x["NowPlayingItem"]["Id"], "PlayCommand": "PlayNow", "StartPositionTicks": int(ps.get("PositionTicks") or 0),
         "SubtitleStreamIndex": index}
    if ps.get("MediaSourceId"):
        q["MediaSourceId"] = ps["MediaSourceId"]
    if ps.get("AudioStreamIndex") is not None:
        q["AudioStreamIndex"] = ps["AudioStreamIndex"]
    r = requests.post(f"{APPS['emby']}/emby/Sessions/{x['Id']}/Playing", headers=key_for("emby", env), params=q, timeout=10)
    return r.ok


def label(s):
    return " ".join(v for v in ((s.get("Codec") or "").upper(), s.get("Language") or "", "forced" if forced(s) else "") if v)


def check(sessions, env, now=None):
    """Switches every player that burns in a picture subtitle to its text twin, once per play, by
    starting it again where it is with the text subtitle. (Emby's remote subtitle command isn't used:
    the Samsung TV app and Emby's web player both take it and then turn subtitles off.)"""
    if env.get("TEXT_SUBTITLES", "yes") == "no":
        return []
    now = now or time.time()
    for k in [k for k, t in _done.items() if now - t > 86400]:
        del _done[k]
    out = []
    for x in sessions or []:
        key = (x.get("Id"), (x.get("NowPlayingItem") or {}).get("Id"))
        if key in _done:
            continue
        p = plan(x)
        if not p:
            continue
        _done[key] = now
        pic, txt = p
        ok = x.get("SupportsRemoteControl") and attempt(restart, x, txt, env)
        out.append(row(x, pic, txt, "switched" if ok else "failed", now))
    if out:
        record(out, now)
    return out


def attempt(fn, x, txt, env):
    try:
        return fn(x, txt["Index"], env)
    except requests.RequestException:
        return False


def row(x, pic, txt, how, now):
    item = x["NowPlayingItem"]
    title = " – ".join(v for v in (item.get("SeriesName"), item.get("Name")) if v)
    return [str(int(now)), x.get("UserName") or "?", x.get("DeviceName") or x.get("Client") or "", title, label(pic), label(txt), how]


def record(rows, now):
    try:
        old = LOG.read_text().splitlines() if LOG.exists() else []
        keep = [r for r in old if r.split("\t", 1)[0].isdigit() and now - int(r.split("\t", 1)[0]) < KEEP_DAYS * 86400]
        keep += ["\t".join(v.replace("\t", " ") for v in r) for r in rows]
        LOG.write_text("\n".join(keep) + "\n")
    except OSError:
        pass


def recent(days=KEEP_DAYS):
    """The switches of the last days, newest first."""
    try:
        rows = [r.split("\t") for r in LOG.read_text().splitlines()]
    except OSError:
        return []
    cut = time.time() - days * 86400
    return [dict(zip(("at", "user", "device", "title", "picture", "text", "how"), r)) for r in reversed(rows)
            if len(r) == 7 and r[0].isdigit() and int(r[0]) >= cut]

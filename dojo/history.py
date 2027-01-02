"""Dojo's watch history: who watched what, from usenet or live TV, on which device, and how it
played. Emby keeps no history of its own without Premiere plugins, so Dojo records it: every few
seconds it reads Emby's sessions (and Dispatcharr's viewers that don't come through Emby) and keeps
one row per play in a small SQLite file in Dojo's data folder, which every backup includes. On its
first run it also brings in what Emby's activity log remembers, so the history doesn't start empty.

Nothing in here talks to the apps: app.py starts the recorder with a function that says what's playing
(notify.py) and one that reads the activity log (watching.py). This file only records and counts."""
import ipaddress
import re
import sqlite3
import threading
import time
from bisect import bisect_right
from collections import Counter, defaultdict
from contextlib import contextmanager

from common import OWN

DB = OWN / "history.db"
POLL = 5            # seconds between looks at what's playing
CARRY_ON = 900      # Dojo was away for at most this long (an update): a play that still runs is the same play
MIN_WATCHED = 60    # a play counts from a minute of watching (skips zapping and previews)

# every column a play has; the table gains new ones by itself when Dojo is updated
COLUMNS = {
    "user": "TEXT", "user_id": "TEXT", "device": "TEXT", "client": "TEXT", "app_version": "TEXT", "ip": "TEXT",
    "via": "TEXT",          # usenet | livetv
    "kind": "TEXT",         # episode | movie | channel | other
    "title": "TEXT",        # "Show S01E02 — Name", a movie, a channel and programme
    "grp": "TEXT",          # what it adds up under: the series, the movie (with year), the channel
    "item_id": "TEXT", "group_id": "TEXT", "server_id": "TEXT",
    "season": "INTEGER", "episode": "INTEGER", "year": "INTEGER",
    "login": "TEXT",        # the IPTV login, for Dispatcharr's own viewers
    "method": "TEXT",       # direct play | direct stream | audio transcoding | transcoding
    "reasons": "TEXT",
    "src_res": "TEXT", "src_codec": "TEXT", "src_hdr": "TEXT", "stream_res": "TEXT", "stream_codec": "TEXT",
    "bitrate": "INTEGER",   # kbit/s as played
    "audio": "TEXT", "subtitles": "TEXT",
    "started": "REAL", "last": "REAL", "watched": "REAL", "paused": "REAL", "position": "REAL", "runtime": "REAL",
    "origin": "TEXT",       # NULL: recorded by Dojo · emby-log: brought in from Emby's activity log
}
DESCRIPTIVE = [c for c in COLUMNS if c not in ("started", "last", "watched", "paused", "origin")]


_ready = []      # the table is checked and brought up to date once per start, not on every read


def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB, timeout=10)
    c.row_factory = sqlite3.Row
    if not _ready:
        _prepare(c)
        _ready.append(True)
    return c


def _prepare(c):
    # WAL: the pages read while the recorder writes every few seconds, without waiting for each other
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("CREATE TABLE IF NOT EXISTS plays (id TEXT PRIMARY KEY)")
    have = {r[1] for r in c.execute("PRAGMA table_info(plays)")}
    for col, typ in COLUMNS.items():
        if col not in have:
            c.execute(f"ALTER TABLE plays ADD COLUMN {col} {typ}")
    c.execute("CREATE INDEX IF NOT EXISTS plays_started ON plays(started)")
    c.execute("CREATE INDEX IF NOT EXISTS plays_user ON plays(user)")
    c.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
    c.execute("INSERT OR IGNORE INTO meta VALUES ('since', ?)", (str(time.time()),))
    c.commit()


def meta(db, k, v=None):
    if v is not None:
        db.execute("INSERT OR REPLACE INTO meta VALUES (?, ?)", (k, str(v)))
        db.commit()
        return v
    r = db.execute("SELECT v FROM meta WHERE k = ?", (k,)).fetchone()
    return r[0] if r else None


class Recorder:
    """Polls what's playing and keeps the plays table current. `sample()` returns a list of
    dicts: key (stable while one thing plays on one device), paused, and the columns above.
    `on_change()` runs when what's playing changed. `backfill()` (optional) returns plays from
    Emby's activity log, brought in once."""

    def __init__(self, sample, on_change=None, backfill=None):
        self.sample, self.on_change, self.backfill = sample, on_change, backfill
        self.active = {}
        self.born = None    # the first look
        self.sig = None

    def start(self):
        threading.Thread(target=self.loop, daemon=True, name="history").start()

    def loop(self):
        try:
            db = connect()
        except (OSError, sqlite3.Error):
            return          # no writable data folder: Dojo works on without a history
        if self.backfill and not meta(db, "emby_log"):
            try:
                n = import_plays(db, self.backfill())
                meta(db, "emby_log", n)
            except Exception:  # Emby not reachable yet: try again on the next start
                pass
        tidied = 0
        while True:
            try:
                self.step(db, self.sample())
            except Exception:  # one bad answer from an app must never stop the recorder
                pass
            if time.time() - tidied > 86400:      # once a day: posters nobody looked at for a month go
                tidied = time.time()
                for f in (DB.parent / "art").glob("*.jpg"):
                    try:
                        if time.time() - f.stat().st_mtime > 30 * 86400:
                            f.unlink()
                    except OSError:
                        pass
            time.sleep(POLL)

    def carried_on(self, db, p, now):
        """The play that was running when Dojo stopped, if this is the same one: same person, player and title."""
        r = db.execute("SELECT id, started, last, watched, paused, position FROM plays WHERE origin IS NULL AND last >= ? "
                       "AND user IS ? AND device IS ? AND client IS ? AND item_id IS ? AND title IS ? ORDER BY last DESC LIMIT 1",
                       (now - CARRY_ON, *(p.get(c) for c in ("user", "device", "client", "item_id", "title")))).fetchone()
        if not r or r["id"] in {a["id"] for a in self.active.values()}:
            return None
        # what was watched while Dojo was away, as far as the player moved on
        moved = (p.get("position") or 0) - (r["position"] or 0)
        seen = moved if 0 < moved <= now - r["last"] + POLL * 2 else 0
        return {"id": r["id"], "t": now, "watched": r["watched"] + seen, "paused": r["paused"], "started": r["started"]}

    def step(self, db, now_playing, now=None):
        now = now or time.time()
        self.born = self.born or now
        seen = set()
        for p in now_playing:
            k = p["key"]
            seen.add(k)
            a = self.active.get(k)
            if a is None and now - self.born < 120:
                a = self.carried_on(db, p, now)
                if a:
                    self.active[k] = a
            if a is None:
                a = self.active[k] = {"id": f"{int(now)}-{abs(hash(k)) % 10**8}", "t": now, "watched": 0.0, "paused": 0.0, "started": now}
            dt = now - a["t"]
            if 0 < dt <= POLL * 6:
                a["paused" if p.get("paused") else "watched"] += dt
            a["t"] = now
            row = {c: p.get(c) for c in DESCRIPTIVE}
            row.update(id=a["id"], started=a["started"], last=now, watched=round(a["watched"], 1), paused=round(a["paused"], 1))
            cols = list(row)
            db.execute(f"INSERT INTO plays ({', '.join(cols)}) VALUES ({', '.join(':' + c for c in cols)}) "
                       f"ON CONFLICT(id) DO UPDATE SET {', '.join(f'{c} = excluded.{c}' for c in cols if c not in ('id', 'started'))}", row)
        for k in list(self.active):
            if k not in seen:
                del self.active[k]
        db.execute("DELETE FROM plays WHERE watched < 15 AND last < ? AND origin IS NULL", (now - 120,))   # zapping
        db.commit()
        sig = sorted((p["key"], bool(p.get("paused"))) for p in now_playing)
        if self.sig is not None and sig != self.sig and self.on_change:
            self.on_change()
        self.sig = sig


SERIES_TEXT = re.compile(r"^(?P<series>.+?) - S(?P<s>\d+), ?Ep(?P<e>\d+)(?: - (?P<name>.+))?$")
RECORDING_TEXT = re.compile(r"^(?P<ch>.+?) - .+? \d{4}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}$")


# Emby's log names a live TV channel "<channel> <number>", e.g. "CH: Sport 1 HD 1219"
CHANNEL_TEXT = re.compile(r"^(?P<ch>.+?\S)\s+(?P<n>\d{1,5})$")


def _norm(name):
    return re.sub(r"\s+", " ", name or "").strip().lower()


def describe_text(what, channels=()):
    """What Emby's log says was played, when the item itself is gone from Emby (a replaced file, a
    live TV programme that has passed, a channel Emby made anew): "Series - S5, Ep7 - Name",
    "Channel - Programme 2026_10_20_17_00_00" or "Channel 1219". CHANNELS: names of channels known
    from elsewhere (Emby's channel list, plays Dojo recorded), lower case."""
    m = SERIES_TEXT.match(what or "")
    if m:
        s, e = int(m.group("s")), int(m.group("e"))
        return {"kind": "episode", "via": "usenet", "grp": m.group("series").strip(), "season": s, "episode": e,
                "title": f"{m.group('series').strip()} S{s:02d}E{e:02d}" + (f" — {m.group('name').strip()}" if m.group("name") else "")}
    m = RECORDING_TEXT.match(what or "")
    if m:
        return {"kind": "channel", "via": "livetv", "grp": m.group("ch").strip(), "title": m.group("ch").strip()}
    m = CHANNEL_TEXT.match(what or "")
    if m:
        ch, n = m.group("ch").strip(), m.group("n")
        # a known channel; else IPTV's usual "XX: Name" / "A | B" with a channel number of two digits
        # or more that isn't a year, so a film like "Apollo 13" or "Mission: Impossible 2" stays a film
        if _norm(ch) in channels or (len(n) >= 2 and not 1900 <= int(n) <= 2099 and re.search(r"[:|#]", ch)):
            return {"kind": "channel", "via": "livetv", "grp": ch, "title": ch}
    return None


def import_plays(db, plays):
    """Plays from Emby's activity log (start and stop of each), kept apart as origin emby-log."""
    n = 0
    for p in plays:
        row = {c: p.get(c) for c in COLUMNS}
        row.update(id=p["id"], origin="emby-log")
        cols = list(row)
        cur = db.execute(f"INSERT OR IGNORE INTO plays ({', '.join(cols)}) VALUES ({', '.join(':' + c for c in cols)})", row)
        n += cur.rowcount
    first = db.execute("SELECT MIN(started) FROM plays").fetchone()[0]
    if first and first < float(meta(db, "since")):
        meta(db, "since", first)
    db.commit()
    return n


# ─────────────────────────────────────────────── reading it back
H = lambda s: round(s / 3600, 1)
share = lambda part, whole: round(100 * part / whole) if whole else 0


@contextmanager
def _reading():
    """The database, or None when Dojo has no data folder it can write (then there's no history)."""
    try:
        db = connect()
    except (OSError, sqlite3.Error):
        yield None
        return
    try:
        yield db
    finally:
        db.close()


def _query(what, rest="", args=(), **filters):
    """SELECT WHAT of the plays that count and fit FILTERS (see _where). None without a history."""
    where, a = _where(**filters)
    with _reading() as db:
        return db and db.execute(f"SELECT {what} FROM plays WHERE {where} {rest}", [*a, *args]).fetchall()


def _where(since=None, until=None, user=None, kind=None, via=None, grp=None, q=None, why=None):
    w, a = ["watched >= ?"], [MIN_WATCHED]
    for cond, val in (("started >= ?", since), ("started < ?", until), ("user = ?", user), ("kind = ?", kind), ("via = ?", via), ("grp = ?", grp)):
        if val is not None:
            w.append(cond)
            a.append(val)
    if why:                      # one of the reasons Emby gave for converting
        w.append("method IN ('transcoding', 'audio transcoding') AND instr('; ' || reasons || '; ', ?)")
        a.append(f"; {why}; ")
    if q:
        text = re.sub(r"([\\%_])", r"\\\1", q)      # a % or _ that was typed is looked for, not a wildcard
        w.append("(" + " OR ".join(f"{c} LIKE ? ESCAPE '\\'" for c in ("title", "grp", "user", "device", "client")) + ")")
        a += [f"%{text}%"] * 5
    return " AND ".join(w), a


def rows(**filters):
    """Every play that fits, oldest first."""
    got = _query("*", "ORDER BY started", **filters)
    return None if got is None else [dict(r) for r in got]


def since():
    with _reading() as db:
        return float(meta(db, "since")) if db else None


def page(page=1, size=25, **filters):
    """One page of the history table, newest first, with the filters applied."""
    total = _query("COUNT(*)", **filters)
    if total is None:
        return None
    return {"total": total[0][0],
            "rows": [dict(r) for r in _query("*", "ORDER BY started DESC LIMIT ? OFFSET ?", (size, (max(1, page) - 1) * size), **filters)],
            "users": [r[0] for r in _query("user", "GROUP BY user ORDER BY MAX(started) DESC")]}


def watched_groups(user=None):
    """Every series, movie and channel anyone (or one person) ever watched."""
    return {r[0] or "" for r in _query("DISTINCT grp", user=user) or []}


def watched_ids(user=None):
    """The Emby ids (episode or movie, and series) of everything watched, for matching requests."""
    return {x for r in _query("DISTINCT item_id, group_id", user=user) or [] for x in r if x}


def groups():
    """Every series, movie and channel ever watched, the latest first: {grp, via, kind, last, art, server}."""
    return [dict(r) for r in _query("grp, via, kind, MAX(started) AS last, COALESCE(group_id, item_id) AS art, server_id AS server",
                                    "GROUP BY grp, via ORDER BY last DESC") or []]


def totals(since):
    """Just the headline numbers (Home), without everything overview() works out."""
    got = _query("COALESCE(SUM(watched), 0), COUNT(DISTINCT user)", since=since)
    return got and {"hours": H(got[0][0]), "viewers": got[0][1]}


def player_name(client):
    """Emby's app name without "Emby for" (Apple TV, Samsung, …)."""
    return re.sub(r"(?i)^emby (for|theater)\s*", "", client or "").strip() or "a player"


COSTS = ["subtitles", "video", "bitrate", "container", "audio"]     # heaviest first


def reason_cost(reason):
    """What a conversion reason costs: burned-in subtitles and the picture are heavy, the sound and
    the file type are light, the bitrate is a setting in the player."""
    r = reason.lower()
    return ("subtitles" if "subtitle" in r else "audio" if "audio" in r else "container" if "file type" in r
            else "bitrate" if "bitrate" in r else "video")


def codec_players(codec, since):
    """Which players played files in this codec since then: {"converted": {player: plays}} for those
    Emby had to convert because they can't decode it (not for bitrate or the like), {"direct": …}
    for those that played it as it is."""
    got = _query("client, method, reasons, COUNT(*)", "AND src_codec = ? GROUP BY client, method, reasons", (codec,), since=since)
    if got is None:
        return None
    out = {"converted": Counter(), "direct": Counter()}
    for client, method, reasons, n in got:
        if method != "transcoding":
            out["direct"][player_name(client)] += n
        elif "video codec" in (reasons or ""):
            out["converted"][player_name(client)] += n
    for name in out["converted"]:
        out["direct"].pop(name, None)
    return out


def _away(ip):
    try:
        return not ipaddress.ip_address(ip).is_private
    except ValueError:
        return False


def capped(since):
    """Plays Emby converted only because of a bitrate limit (the player's quality setting, the
    viewer's connection or Emby's limit for streams away from home), split into at home and away by
    the viewer's address. None without a history."""
    got = _query("device, client, method, reasons, ip, watched", "AND COALESCE(via, '') != 'livetv'", since=since)
    if got is None:
        return None
    players = defaultdict(lambda: [0.0, 0.0])          # (device, app) → capped seconds, of them away
    for r in got:
        if r["method"] == "transcoding" and "bitrate" in (r["reasons"] or ""):
            p = players[(r["device"] or "", player_name(r["client"]))]
            p[0] += r["watched"]
            p[1] += r["watched"] if _away(r["ip"]) else 0
    secs, total = sum(c for c, _ in players.values()), watched(got)
    return {"hours": H(total), "capped_h": H(secs), "away_h": H(sum(away for _, away in players.values())), "pct": share(secs, total),
            "players": [{"device": device, "app": app, "hours": H(c), "away": away >= c / 2}
                        for (device, app), (c, away) in sorted(players.items(), key=lambda kv: -kv[1][0])]}


# ─────────────────────────────────────────────── the numbers
def done(r):
    """Watched to the end, or close enough (the credits)."""
    return bool(r["via"] != "livetv" and r["runtime"] and r["position"] and r["position"] >= 0.9 * r["runtime"])


def converted(r):
    """Whether Emby converted the picture or the sound. Repackaging (direct stream) costs nothing and doesn't count."""
    return r["method"] in ("transcoding", "audio transcoding")


def watched(rs):
    return sum(r["watched"] for r in rs)


def summary(rs):
    """The headline numbers of some plays."""
    vod = [r for r in rs if r["via"] != "livetv" and r["runtime"]]
    return {"plays": len(rs), "hours": H(watched(rs)), "titles": len({r["grp"] for r in rs}),
            "finished_pct": share(sum(map(done, vod)), len(vod)) if vod else None,
            "transcode_pct": share(watched(filter(converted, rs)), watched(rs))}


def heat_map(rs):
    """Minutes watched per weekday (Monday first) and hour, local time: a play counts in every hour it ran through."""
    heat = [[0.0] * 24 for _ in range(7)]
    for r in rs:
        t, stop = r["started"], r["started"] + r["watched"]
        while t < stop:
            lt = time.localtime(t)
            s = min(3600 - lt.tm_min * 60 - lt.tm_sec, stop - t)      # to the end of this hour; a part of a second more or less doesn't matter
            heat[lt.tm_wday][lt.tm_hour] += s / 60
            t += s
    return [[round(m) for m in day] for day in heat]


def most_watched(rs, name, rank="watched", n=6):
    """The top N of what NAME gives for each play (a title, a person), by time watched or by how many people watched."""
    g = defaultdict(list)
    for r in rs:
        if name(r):
            g[name(r)].append(r)
    any_of = lambda plays, col: next((r[col] for r in plays if r[col]), None)
    out = [{"name": k, "hours": watched(p), "plays": len(p), "viewers": len({r["user"] for r in p}), "via": p[-1]["via"],
            "art": any_of(p, "group_id") or any_of(p, "item_id"), "user_id": any_of(p, "user_id")} for k, p in g.items()]
    out.sort(key=lambda x: (-x["viewers"] if rank == "viewers" else 0, -x["hours"]))
    return [{**x, "hours": H(x["hours"])} for x in out[:n]]


def buckets(start, end):
    """Time buckets for the charts: hours for a day, days up to two months, then weeks. Each from its first second
    to the next one's, so a day that's an hour shorter or longer (the clocks change) stays one day."""
    span = end - start
    lt = time.localtime(start)
    hourly = span <= 2 * 86400
    step, fmt = (3600, "%H:00") if hourly else (86400, "%a %d") if span <= 62 * 86400 else (7 * 86400, "%d %b")
    out, i = [], 0
    while True:
        t = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, lt.tm_hour, 0, 0, 0, 0, lt.tm_isdst)) + i * 3600 if hourly \
            else time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday + i * (step // 86400), 0, 0, 0, 0, 0, -1))
        if t >= end:
            return out, step
        out.append((t, time.strftime(fmt, time.localtime(t))))
        i += 1


KINDS = {"episode": "Episodes", "movie": "Movies", "channel": "Live TV"}


def over_time(rs, bks):
    """Plays and hours per bucket, by kind and by how they played."""
    out = [{"label": label, "plays": dict.fromkeys(KINDS.values(), 0), "hours": dict.fromkeys(KINDS.values(), 0.0),
            "how": {"Direct play": 0.0, "Direct stream": 0.0, "Transcode": 0.0}} for _, label in bks]
    starts = [t for t, _ in bks]
    for r in rs:
        i = bisect_right(starts, r["started"]) - 1
        if i < 0:
            continue
        b, hours = out[i], r["watched"] / 3600
        kind = KINDS.get(r["kind"]) or ("Live TV" if r["via"] == "livetv" else "Episodes")
        b["plays"][kind] += 1
        b["hours"][kind] += hours
        if r["method"]:
            b["how"]["Transcode" if converted(r) else "Direct stream" if r["method"] == "direct stream" else "Direct play"] += hours
    for b in out:
        for part in ("hours", "how"):
            b[part] = {k: round(h, 2) for k, h in b[part].items()}
    return out


def most_at_once(rs):
    """The most plays that ran at the same time, and when that was."""
    peak, now, at = 0, 0, None
    for t, step in sorted([(r["started"], 1) for r in rs] + [(r["last"], -1) for r in rs]):
        now += step
        if now > peak:
            peak, at = now, t
    return peak, at


SIZES = ["2160p", "1440p", "1080p", "720p", "576p", "480p", "SD"]


def picture_sizes(rs):
    """Plays per picture size: what the file has, and what reached the player."""
    source = Counter(r["src_res"] for r in rs if r["src_res"])
    sent = Counter(r["stream_res"] or r["src_res"] for r in rs if r["src_res"])
    return [{"res": k, "source": source[k], "stream": sent[k]}
            for k in sorted(source | sent, key=lambda k: SIZES.index(k) if k in SIZES else len(SIZES))]


def conversions(rs):
    """(how well each player did, why Emby converted): the players by time watched, the reasons the heaviest first."""
    players, reasons = defaultdict(list), defaultdict(Counter)       # reason → {player: plays}
    for r in rs:
        players[player_name(r["client"] or r["device"])].append(r)
    devices = []
    for name, plays in players.items():
        why = Counter(x for r in plays if converted(r) for x in (r["reasons"] or "").split("; ") if x)
        for reason, n in why.items():
            reasons[reason][name] += n
        devices.append({"device": name, "hours": H(watched(plays)), "plays": len(plays), "transcode_pct": share(watched(filter(converted, plays)), watched(plays)),
                        "why": why.most_common(1)[0][0] if why else None})
    return (sorted(devices, key=lambda x: -x["hours"])[:10],
            sorted(({"reason": k, "n": c.total(), "players": [p for p, _ in c.most_common(3)], "more_players": max(0, len(c) - 3)}
                    for k, c in reasons.items()), key=lambda x: (COSTS.index(reason_cost(x["reason"])), -x["n"])))


def overview(start, end=None):
    """Everything on the Watching page for one period."""
    end = end or time.time()
    rs = rows(since=start, until=end)
    if rs is None:
        return None
    title_of = lambda r: r["grp"]
    of_kind = {"series": [r for r in rs if r["kind"] == "episode"], "movies": [r for r in rs if r["kind"] == "movie"],
               "channels": [r for r in rs if r["via"] == "livetv"]}
    bks, step = buckets(start, end)
    peak, peak_at = most_at_once(rs)
    devices, reasons = conversions(rs)
    longest = max(rs, key=lambda r: r["watched"], default=None)
    return {
        "since": since(), "step": step,
        "totals": {**summary(rs), "viewers": len({r["user"] for r in rs}), "live_pct": share(watched(of_kind["channels"]), watched(rs)),
                   "peak": peak, "peak_at": peak_at, "paused_h": H(sum(r["paused"] or 0 for r in rs)),
                   "from_log": sum(1 for r in rs if r["origin"] == "emby-log")},
        "cards": {**{k: {"hours": most_watched(of, title_of), "viewers": most_watched(of, title_of, "viewers")} for k, of in of_kind.items()},
                  "people": most_watched(rs, lambda r: r["user"], n=8)},
        "by_time": over_time(rs, bks),
        "heat": heat_map(rs),
        "resolution": picture_sizes(rs),
        "devices": devices,
        "reasons": reasons,
        "longest": {"user": longest["user"], "title": longest["grp"] or longest["title"], "hours": H(longest["watched"])} if longest else None,
    }


def person(user, start):
    """One person: who they are and everything they ever played, and the numbers since START."""
    rs = rows(user=user)
    if rs is None:
        return None
    period = [r for r in rs if r["started"] >= start]
    players, ips = defaultdict(list), defaultdict(list)
    for r in rs:
        players[r["client"] or r["device"] or "?"].append(r)
        if r["ip"]:
            ips[r["ip"]].append(r)
    newest = rs[::-1]
    return {
        "user": user, "user_id": next((r["user_id"] for r in newest if r["user_id"]), None),
        "first": rs[0]["started"] if rs else None, "last": newest[0]["started"] if rs else None, "hours_ever": H(watched(rs)),
        "totals": summary(period), "heat": heat_map(period), "top": most_watched(period, lambda r: r["grp"], n=8),
        "players": sorted(({"player": k, "device": next((r["device"] for r in reversed(p) if r["device"]), ""), "plays": len(p),
                            "hours": H(watched(p)), "last": p[-1]["started"]} for k, p in players.items()), key=lambda x: -x["plays"]),
        "ips": sorted(({"ip": k, "player": p[-1]["client"] or p[-1]["device"] or "", "plays": len(p), "last": p[-1]["started"]}
                       for k, p in ips.items()), key=lambda x: -x["last"])[:10],
        "recent": [{"title": r["title"], "grp": r["grp"], "art": r["group_id"] or r["item_id"], "when": r["started"], "via": r["via"]} for r in newest[:12]],
    }


def title(grp, via=None):
    """One series, movie or channel: who watched it, how much, and which episodes."""
    rs = rows(grp=grp, via=via)
    if rs is None:
        return None
    viewers, episodes = defaultdict(list), defaultdict(list)
    for r in rs:
        viewers[r["user"]].append(r)
        if r["kind"] == "episode":
            episodes[r["item_id"] or r["title"]].append(r)
    return {
        "art": rs[-1]["group_id"] or rs[-1]["item_id"] if rs else None,
        "totals": {"plays": len(rs), "hours": H(watched(rs)), "viewers": len(viewers),
                   "first": rs[0]["started"] if rs else None, "last": rs[-1]["started"] if rs else None},
        "viewers": sorted(({"user": k, "user_id": next((r["user_id"] for r in p if r["user_id"]), None), "plays": len(p), "hours": H(watched(p)),
                            "last": p[-1]["started"], "done": sum(map(done, p))} for k, p in viewers.items()), key=lambda x: -x["hours"]),
        "episodes": [{"title": p[-1]["title"], "viewers": sorted({r["user"] for r in p}), "done": sorted({r["user"] for r in p if done(r)})}
                     for p in sorted(episodes.values(), key=lambda p: (p[-1]["season"] or 0, p[-1]["episode"] or 0))],
    }

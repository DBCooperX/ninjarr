"""One title's story across the apps: asked for in Seerr, picked and imported by Sonarr or Radarr,
watched in Emby, found damaged by ninjarr's checks, reported by a viewer, replaced. Dojo's glue in
one list, for a title's page.

build_story() is pure (testable on its own); app.py collects what it reads."""
import re

SXXEYY = re.compile(r"S(\d{1,2})E(\d{1,3})", re.I)
KIND_WORDS = {"stops": "it stops or hangs", "language": "wrong language", "wrong": "wrong movie or episode"}
ARR_EVENTS = {"grabbed": "grab", "downloadFolderImported": "import", "episodeFileImported": "import", "movieFileImported": "import",
              "downloadFailed": "failed", "importFailed": "failed", "episodeFileDeleted": "deleted", "movieFileDeleted": "deleted"}


def norm(t):
    """Titles as the apps spell them differ in marks and case: "Marvel's Agents of S.H.I.E.L.D." ~ "Marvels Agents of SHIELD"."""
    return re.sub(r"[^a-z0-9]+", "", (t or "").lower())


def split_year(grp):
    """"Some Film (2001)" → ("Some Film", 2001); a series name → (name, None)."""
    m = re.match(r"^(.*?)\s*\((\d{4})\)$", grp or "")
    return (m.group(1), int(m.group(2))) if m else (grp or "", None)


def find_item(items, grp):
    """The Sonarr series or Radarr movie that GRP (the name Emby files plays under) stands for."""
    name, year = split_year(grp)
    want = norm(name)
    hits = [x for x in items or [] if want and norm(x.get("title")) == want]
    if year:
        hits = [x for x in hits if not x.get("year") or abs(int(x["year"]) - year) <= 1] or hits
    return hits[0] if hits else None


def ep_label(season, episode):
    return f"S{int(season):02d}E{int(episode):02d}" if season is not None and episode is not None else ""


def build_story(grp, kind, arr_history, requests, cut, reports, plays, ts, limit=40):
    """Events for one title, oldest first, at most LIMIT (the newest): {t, tone, ep, what, sub}.
    tone: info · good · bad · you (something you did). ts turns an app's date string into seconds."""
    ev = []
    for r in requests or []:
        who = (r.get("requestedBy") or {}).get("displayName") or ""
        ev.append({"t": ts(r.get("createdAt")), "tone": "info", "ep": "", "what": f"Requested{f' by {who}' if who else ''}", "sub": "in Seerr"})
    for h in arr_history or []:
        k = ARR_EVENTS.get(h.get("eventType"))
        if not k:
            continue
        e = h.get("episode") or {}
        ep = ep_label(e.get("seasonNumber"), e.get("episodeNumber"))
        data = h.get("data") or {}
        app = "Radarr" if kind == "movie" else "Sonarr"
        what, sub, tone = {
            "grab": ("Release picked", f"{app} · {h.get('sourceTitle', '')}" + (f" · from {data['indexer']}" if data.get("indexer") else ""), "info"),
            "import": ("In the library", h.get("sourceTitle", ""), "good"),
            "failed": ("Download failed", data.get("message") or h.get("sourceTitle", ""), "bad"),
            "deleted": ("File removed", f"{app} · {h.get('sourceTitle', '')}", "info"),
        }[k]
        ev.append({"t": ts(h.get("date")), "tone": tone, "ep": ep, "what": what, "sub": sub})
    by_words = {"read": "the quick read", "playback": "playback", "report": "a viewer's report", "fullread": "a full read"}
    for c in cut or []:
        m = SXXEYY.search(c.get("file") or "")
        ep = ep_label(*m.groups()) if m else ""
        found = by_words.get(c.get("by"), "a check")
        if c.get("state") == "replaced":
            ev.append({"t": c["at"], "tone": "bad", "ep": ep, "what": "Found damaged and replaced", "sub": f"found by {found} · {c.get('file', '')}"})
        else:
            ev.append({"t": c["at"], "tone": "bad", "ep": ep, "what": "Found damaged", "sub": f"found by {found}; pick another release in {'Radarr' if c.get('app') == 'radarr' else 'Sonarr'}"})
    for r in reports or []:
        m = SXXEYY.search(r.get("title") or "")
        ep = ep_label(*m.groups()) if m else ""
        note = f" · “{r['note']}”" if r.get("note") else ""
        ev.append({"t": r["at"], "tone": "bad", "ep": ep, "what": f"{r.get('name', '?')} reported: {KIND_WORDS.get(r.get('kind'), 'a problem')}", "sub": note.lstrip(" ·")})
        if r.get("status") == "replaced":
            ev.append({"t": r.get("replaced_at") or r["at"] + 1, "tone": "you" if r.get("by_admin") else "info", "ep": ep,
                       "what": "You pressed Replace" if r.get("by_admin") else "Replaced after the report", "sub": "blocklisted, another release fetched"})
        elif r.get("status") == "dismissed":
            ev.append({"t": r["at"] + 1, "tone": "you", "ep": ep, "what": "You kept it", "sub": ""})
    for p in plays or []:
        ep = ep_label(p.get("season"), p.get("episode")) if p.get("kind") == "episode" else ""
        mins = max(1, round((p.get("watched") or 0) / 60))
        done = p.get("runtime") and p.get("position") and p["position"] >= 0.9 * p["runtime"]
        where = p.get("device") or p.get("client") or ""
        ev.append({"t": p["started"], "tone": "good" if done else "info", "ep": ep,
                   "what": f"{p.get('user', '?')} watched it to the end" if done else f"{p.get('user', '?')} watched {mins} min",
                   "sub": where})
    ev = [e for e in ev if e["t"]]
    ev.sort(key=lambda e: e["t"])
    return {"events": ev[-limit:], "earlier": max(0, len(ev) - limit)}

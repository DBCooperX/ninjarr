"""One title's story across the apps: asked for in Seerr, picked and imported by Sonarr or Radarr,
watched in Emby, found damaged by ninjarr's checks, reported by a viewer, replaced. Dojo's glue in
one list, for a title's page.

build_story() is pure (testable on its own); app.py collects what it reads."""
import re

SXXEYY = re.compile(r"S(\d{1,2})E(\d{1,3})", re.I)
KIND_WORDS = {"stops": "it stops or hangs", "language": "wrong language", "wrong": "wrong movie or episode"}
ARR_EVENTS = {"grabbed": "grab", "downloadFolderImported": "import", "episodeFileImported": "import", "movieFileImported": "import",
              "downloadFailed": "failed", "importFailed": "failed", "episodeFileDeleted": "deleted", "movieFileDeleted": "deleted"}


UMLAUTS = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})


def norm(t):
    """Titles as the apps spell them differ in marks and case: "Marvel's Agents of S.H.I.E.L.D." ~ "Marvels Agents of SHIELD",
    "Die Brücke" ~ "Die.Bruecke"."""
    return re.sub(r"[^a-z0-9]+", "", (t or "").lower().translate(UMLAUTS))


def names(x):
    """Every name a Sonarr series, Radarr movie or Emby item goes by: its title, original title
    (Emby may show a German one, Sonarr the English one) and alternate titles."""
    out = [x.get("title"), x.get("originalTitle"), x.get("Name"), x.get("OriginalTitle")]
    out += [a.get("title") for a in x.get("alternateTitles") or [] if isinstance(a, dict)]
    return [n for n in out if isinstance(n, str) and n]


def ids(x):
    """{"tvdb:1", "tmdb:2", "imdb:tt3"} for an arr item or an Emby item (ProviderIds)."""
    pid = {k.lower(): v for k, v in (x.get("ProviderIds") or {}).items()}
    raw = {"tvdb": x.get("tvdbId") or pid.get("tvdb"), "tmdb": x.get("tmdbId") or pid.get("tmdb"),
           "imdb": x.get("imdbId") or pid.get("imdb")}
    return {f"{k}:{str(v).lower()}" for k, v in raw.items() if v not in (None, "", 0, "0")}


def split_year(grp):
    """"Some Film (2001)" → ("Some Film", 2001); a series name → (name, None)."""
    m = re.match(r"^(.*?)\s*\((\d{4})\)$", grp or "")
    return (m.group(1), int(m.group(2))) if m else (grp or "", None)


def belongs(t, keys):
    """Whether a title or file name (a release, a library file, "Show S01E02 · Name") is one of KEYS
    (norm()ed names of the title) followed by anything."""
    n = norm((t or "").rsplit("/", 1)[-1])
    return any(len(k) >= 3 and n.startswith(k) for k in keys)


def ep_label(season, episode):
    return f"S{int(season):02d}E{int(episode):02d}" if season is not None and episode is not None else ""


def ep_span(eps):
    """["S02E01", "S02E02", "S02E03"] → "S02E01–E03"; episodes of several seasons → "S01–S03"."""
    eps = sorted({e for e in eps if e})
    if len(eps) < 2:
        return "".join(eps)
    first, last = SXXEYY.match(eps[0]), SXXEYY.match(eps[-1])
    return f"{eps[0]}–E{last[2]}" if first[1] == last[1] else f"S{first[1]}–S{last[1]}"


def fold_packs(ev):
    """A season pack is one release: what happened to it is one line, not one per episode."""
    out, open_ = [], {}
    for e in ev:
        k = (e["what"], e["sub"])
        p = open_.get(k)
        if e["kind"] == "file" and e["sub"] and p and e["t"] - p["t"] < 6 * 3600:
            p["eps"].append(e["ep"])
            continue
        e = {**e, "eps": [e["ep"]]}
        open_[k] = e
        out.append(e)
    return [{**e, "ep": ep_span(e["eps"])} for e in out]


def fold_plays(ev):
    """Plays with nothing else in between become one line: the page lists every play further down.
    The last one before a report or a find stays on its own: it's what someone ran into."""
    out, run = [], []

    def close(keep_last):
        last = run.pop() if keep_last and run else None
        if len(run) > 1:
            who = list(dict.fromkeys(e["user"] for e in run))
            out.append({"t": run[-1]["t"], "since": run[0]["t"], "tone": "good", "ep": ep_span([e["ep"] for e in run]), "kind": "play",
                        "what": f"{who[0]} watched {len(run)} times" if len(who) == 1 else f"Watched {len(run)} times by {len(who)} people",
                        "sub": "" if len(who) == 1 else ", ".join(who[:4]) + (f" and {len(who) - 4} more" if len(who) > 4 else "")})
        else:
            out.extend(run)
        run.clear()
        if last:
            out.append(last)

    for e in ev:
        if e["kind"] == "play":
            run.append(e)
        else:
            close(e["kind"] == "trouble")
            out.append(e)
    close(False)
    return out


def build_story(grp, kind, arr_history, requests, cut, reports, plays, ts, limit=40):
    """Events for one title, oldest first: {t, tone, ep, what, sub}. A season pack is one line, and so are
    plays in a row ("since" is the first of them). Requests, damage, reports and what you did are always
    there; of the releases picked, imported and removed only the newest LIMIT, "earlier" counts the rest.
    tone: info · good · bad · you (something you did). ts turns an app's date string into seconds."""
    ev = []
    for r in requests or []:
        who = (r.get("requestedBy") or {}).get("displayName") or ""
        ev.append({"t": ts(r.get("createdAt")), "kind": "asked", "tone": "info", "ep": "", "what": f"Requested{f' by {who}' if who else ''}", "sub": "in Seerr"})
    for h in arr_history or []:
        k = ARR_EVENTS.get(h.get("eventType"))
        if not k:
            continue
        e = h.get("episode") or {}
        ep = ep_label(e.get("seasonNumber"), e.get("episodeNumber"))
        data = h.get("data") or {}
        app = "Radarr" if kind == "movie" else "Sonarr"
        what, sub, tone = {
            "grab": ("Release picked", f"{app} · {h.get('sourceTitle', '')}" + (f" · from {data['indexer'].removesuffix(' (Prowlarr)')}" if data.get("indexer") else ""), "info"),
            "import": ("In the library", h.get("sourceTitle", ""), "good"),
            "failed": ("Download failed", data.get("message") or h.get("sourceTitle", ""), "bad"),
            "deleted": ("File removed", f"{app} · {h.get('sourceTitle', '')}", "info"),
        }[k]
        ev.append({"t": ts(h.get("date")), "kind": "file", "tone": tone, "ep": ep, "what": what, "sub": sub})
    by_words = {"playback": "playback and a full read", "report": "a viewer's report", "you": "you", "aiostreams": "AIOStreams' check"}
    for c in cut or []:
        m = SXXEYY.search(c.get("file") or "")
        ep = ep_label(*m.groups()) if m else ""
        found = by_words.get(c.get("by"), "a check")
        if c.get("state") == "replaced":
            ev.append({"t": c["at"], "kind": "trouble", "tone": "bad", "ep": ep, "what": "Found damaged and replaced", "sub": f"found by {found} · {c.get('file', '')}"})
        elif c.get("state") == "looking":
            ev.append({"t": c["at"], "kind": "trouble", "tone": "bad", "ep": ep, "what": "Found damaged, another copy is being looked for", "sub": f"found by {found} · {c.get('file', '')}"})
        else:
            ev.append({"t": c["at"], "kind": "trouble", "tone": "bad", "ep": ep, "what": "Found damaged", "sub": f"found by {found}; pick another release in {'Radarr' if c.get('app') == 'radarr' else 'Sonarr'}"})
    for r in reports or []:
        m = SXXEYY.search(r.get("title") or "")
        ep = ep_label(*m.groups()) if m else ""
        note = f" · “{r['note']}”" if r.get("note") else ""
        ev.append({"t": r["at"], "kind": "trouble", "tone": "bad", "ep": ep, "what": f"{r.get('name', '?')} reported: {KIND_WORDS.get(r.get('kind'), 'a problem')}", "sub": note.lstrip(" ·")})
        if r.get("status") == "replaced":
            ev.append({"t": r.get("replaced_at") or r["at"] + 1, "kind": "answer", "tone": "you" if r.get("by_admin") else "info", "ep": ep,
                       "what": "You pressed Replace" if r.get("by_admin") else "Replaced after the report", "sub": "blocklisted, another release fetched"})
        elif r.get("status") == "dismissed":
            ev.append({"t": r["at"] + 1, "kind": "answer", "tone": "you", "ep": ep, "what": "You kept it", "sub": ""})
    for p in plays or []:
        ep = ep_label(p.get("season"), p.get("episode")) if p.get("kind") == "episode" else ""
        mins = max(1, round((p.get("watched") or 0) / 60))
        done = p.get("runtime") and p.get("position") and p["position"] >= 0.9 * p["runtime"]
        where = p.get("device") or p.get("client") or ""
        ev.append({"t": p["started"], "kind": "play", "user": p.get("user", "?"), "tone": "good" if done else "info", "ep": ep,
                   "what": f"{p.get('user', '?')} watched it to the end" if done else f"{p.get('user', '?')} watched {mins} min",
                   "sub": where})
    ev = [e for e in ev if e["t"]]
    ev.sort(key=lambda e: e["t"])
    ev = fold_packs(ev)
    files = [e for e in ev if e["kind"] == "file"]
    old = {id(e) for e in files[:max(0, len(files) - limit)]}
    ev = fold_plays([e for e in ev if id(e) not in old])
    return {"events": [{k: e[k] for k in ("t", "since", "tone", "ep", "what", "sub") if k in e} for e in ev], "earlier": len(old)}

# shellcheck shell=bash
# ninjarr — the library check: is every release behind the library still whole on usenet?
#
# AIOStreams does the checking itself (write_aiostreams_env: USENET_RECHECK_DEPTH=full). In the night
# hours (USENET_RECHECK_WINDOW) it asks the providers for every part of each release that's due:
# new posts often, ones older than 30 days once a month. A release with parts missing is handed back
# to Sonarr/Radarr, which blocklist it and get another copy. This file reads what it did from
# AIOStreams' database for Dojo (every 5 minutes, from host-status), and `check-library` (Dojo's
# "Check whole library") makes every release due, so the next night checks them all, and has
# ninjarr's own quick read (lib/cutcheck.sh) look at every file again, starting right away.
#
# .state/libcheck.json   the numbers Dojo → Stats → Files shows
# .state/libcheck.since  epoch ms: when ninjarr first asked for full checks (earlier ones were samples)
# .state/libcheck.asked  epoch s: the last "Check whole library"

LIBCHECK_WINDOW='02:00-08:00'   # AIOStreams' night hours for checking (its server time = TZ)

libcheck_db() { local db="$NINJARR_DATA/appdata/aiostreams/db.sqlite"; [[ -f "$db" ]] && printf '%s' "$db"; }

# libcheck_q DB SQL — rows tab-separated; fails when the database can't be read or has changed shape
libcheck_q() { sqlite3 -readonly -separator $'\t' "$1" ".timeout 10000" "$2" 2>>"${LOG:-/dev/null}"; }

# The releases Sonarr and Radarr took from AIOStreams that can still be played
LIBCHECK_MINE="origin = 'sabnzbd' AND status IN ('available', 'degraded')"

libcheck_since() {
  local f="$ROOT/.state/libcheck.since"
  [[ -s "$f" ]] || echo "$(( $(date +%s) * 1000 ))" >"$f"
  cat "$f"
}

# libcheck_summary — what AIOStreams' check did, for Dojo
libcheck_summary() {
  local db out now since asked night window row recent
  db=$(libcheck_db) || return 0
  mkdir -p "$ROOT/.state"
  out="$ROOT/.state/libcheck.json"
  now=$(( $(date +%s) * 1000 )); since=$(libcheck_since)
  asked=$(cat "$ROOT/.state/libcheck.asked" 2>/dev/null || echo 0); [[ "$asked" =~ ^[0-9]+$ ]] || asked=0
  night=$(( now - 86400000 )); window=$(( now - 30 * 86400000 ))
  row=$(libcheck_q "$db" "SELECT
      COUNT(*),
      COALESCE(SUM(last_checked_at >= $since), 0),
      COALESCE(SUM(last_checked_at >= $(( asked * 1000 )) AND $asked > 0), 0),
      COALESCE(SUM((next_check_at IS NULL OR next_check_at <= $now) AND nzb_url IS NOT NULL), 0),
      COALESCE(SUM(last_checked_at >= $night), 0),
      COALESCE(SUM(status = 'degraded'), 0),
      COALESCE(MAX(last_checked_at), 0)
    FROM usenet_library WHERE $LIBCHECK_MINE") || return 0
  # replacements AIOStreams started (arr_link.repair), newest first, 30 days
  recent=$(libcheck_q "$db" "SELECT json_object('name', COALESCE(name, nzb_hash), 'state', json_extract(arr_link, '\$.repair.state'),
        'reason', json_extract(arr_link, '\$.repair.reason'), 'at', json_extract(arr_link, '\$.repair.lastAt'),
        'error', json_extract(arr_link, '\$.repair.lastError'))
      FROM usenet_library WHERE origin = 'sabnzbd' AND json_extract(arr_link, '\$.repair.state') IS NOT NULL
        AND COALESCE(json_extract(arr_link, '\$.repair.lastAt'), json_extract(arr_link, '\$.repair.nextAt'), 0) >= $window
      ORDER BY COALESCE(json_extract(arr_link, '\$.repair.lastAt'), 0) DESC LIMIT 100") || recent=""
  local total full swept due lastnight degraded last
  IFS=$'\t' read -r total full swept due lastnight degraded last <<<"$row"
  [[ "$total" =~ ^[0-9]+$ ]] || return 0
  printf '%s\n' "$recent" | jq -s \
    --argjson at "$now" --argjson since "$since" --argjson asked "$(( asked * 1000 ))" \
    --argjson total "$total" --argjson full "$full" --argjson swept "$swept" --argjson due "$due" \
    --argjson night "$lastnight" --argjson degraded "$degraded" --argjson last "$last" \
    --arg window "$LIBCHECK_WINDOW" \
    '{at: $at, since: $since, asked: $asked, window: $window, releases: $total, checked: $full, swept: $swept,
      due: $due, last_night: $night, degraded: $degraded, last_check: $last,
      repairs: map(select(type == "object"))}' >"$out.tmp" 2>>"${LOG:-/dev/null}" && mv -f "$out.tmp" "$out"
}

# check-library — every release due for AIOStreams' full check tonight, every file for ninjarr's quick
# read now (Dojo's "Check whole library")
check_library() {
  local db n
  mkdir -p "$ROOT/.state"
  date +%s >"$ROOT/.state/libcheck.asked"
  ok "ninjarr's quick read looks at every file again, starting within 5 minutes (Stats → Files shows how far it got)"
  db=$(libcheck_db) || { warn "AIOStreams' database isn't there — is AIOStreams set up?"; return 0; }
  command -v sqlite3 >/dev/null || die "sqlite3 is missing — run ./bootstrap.sh once, it installs it"
  libcheck_since >/dev/null
  # due now, so AIOStreams' night check takes all of them (a dead one is never checked again: left out)
  n=$(sqlite3 "$db" ".timeout 15000" "UPDATE usenet_library SET next_check_at = 0
        WHERE $LIBCHECK_MINE AND nzb_url IS NOT NULL; SELECT changes();" 2>>"$LOG") \
    || die "AIOStreams' database couldn't be changed (see $LOG) — nothing else was changed"
  ok "AIOStreams checks every part of all ${n:-0} releases in the night hours ($LIBCHECK_WINDOW)"
  libcheck_summary || true
}

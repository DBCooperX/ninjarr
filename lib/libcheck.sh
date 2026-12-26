# shellcheck shell=bash
# ninjarr — the library check: is every release behind the library still whole on usenet?
#
# AIOStreams does the checking itself (write_aiostreams_env: USENET_RECHECK_DEPTH=full), at any hour:
# its engine always serves playback first, and a release that's playing is left for later. It asks
# the providers for every part of each release that's due: new posts often, ones older than 30 days
# once a month. A release with parts missing is handed back to Sonarr/Radarr, which blocklist it and
# get another copy. This file reads what it did from AIOStreams' database for Dojo (every 5 minutes,
# from host-status), and `check-library` (Dojo's "Check whole library") makes every release due
# right away.
#
# A replaced release stays in AIOStreams' list on purpose: there it's marked damaged, which keeps
# AIOStreams from offering it again in its own search results. But AIOStreams keeps checking it, and
# logs a replacement for it every time. libcheck_park takes those out of the checks, only when
# Sonarr/Radarr finished replacing it and no library file points at it any more.
#
# .state/libcheck.json   the numbers Dojo → Library shows
# .state/libcheck.asked  epoch s: the last "Check whole library"


libcheck_db() { local db="$NINJARR_DATA/appdata/aiostreams/db.sqlite"; [[ -f "$db" ]] && printf '%s' "$db"; }

# libcheck_q DB SQL — rows tab-separated; fails when the database can't be read or has changed shape
libcheck_q() { sqlite3 -readonly -separator $'\t' "$1" ".timeout 10000" "$2" 2>>"${LOG:-/dev/null}"; }

# The releases Sonarr and Radarr took from AIOStreams that can still be played, without the ones
# already replaced (AIOStreams keeps those in its list, but nothing in the library points at them)
LIBCHECK_MINE="origin = 'sabnzbd' AND status IN ('available', 'degraded')
  AND COALESCE(json_extract(arr_link, '\$.repair.state'), '') <> 'done'"

LIBCHECK_PARKED=253402300799000   # next_check_at of a parked release: the year 9999, so never

# libcheck_inuse — the releases library files point at (their links end in by-id/<hash>/…)
libcheck_inuse() {
  find "$NINJARR_DATA/library" -type l -printf '%l\n' 2>/dev/null \
    | awk -F/ '{ for (i = 1; i < NF; i++) if ($i == "by-id") { print $(i + 1); next } }' | sort -u
}

# libcheck_park DB — replaced releases nothing points at: no more checks (kept, still marked damaged)
libcheck_park() {
  local db=$1 inuse sql
  inuse=$(libcheck_inuse | sed "s/'/''/g; s/.*/('&')/" | paste -sd, -)
  sql="CREATE TEMP TABLE inuse (k TEXT PRIMARY KEY);"
  [[ -n "$inuse" ]] && sql+="INSERT OR IGNORE INTO inuse VALUES $inuse;"
  sql+="UPDATE usenet_library SET next_check_at = $LIBCHECK_PARKED
          WHERE origin = 'sabnzbd' AND status IN ('degraded', 'failed')
            AND json_extract(arr_link, '\$.repair.state') = 'done'
            AND COALESCE(next_check_at, 0) <> $LIBCHECK_PARKED AND COALESCE(protected, 0) = 0
            AND nzb_hash NOT IN (SELECT k FROM inuse);
        SELECT changes();"
  sqlite3 "$db" ".timeout 15000" "$sql" 2>>"${LOG:-/dev/null}"
}

# libcheck_summary — what AIOStreams' check did, for Dojo
libcheck_summary() {
  local db out now asked night window row recent
  db=$(libcheck_db) || return 0
  mkdir -p "$ROOT/.state"
  out="$ROOT/.state/libcheck.json"
  local parked
  libcheck_park "$db" >/dev/null || true
  parked=$(libcheck_q "$db" "SELECT COUNT(*) FROM usenet_library WHERE next_check_at = $LIBCHECK_PARKED") || parked=0
  [[ "$parked" =~ ^[0-9]+$ ]] || parked=0
  now=$(( $(date +%s) * 1000 ))
  asked=$(cat "$ROOT/.state/libcheck.asked" 2>/dev/null || echo 0); [[ "$asked" =~ ^[0-9]+$ ]] || asked=0
  night=$(( now - 86400000 )); window=$(( now - 30 * 86400000 ))
  row=$(libcheck_q "$db" "SELECT
      COUNT(*),
      COALESCE(SUM(last_checked_at > 0), 0),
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
    --argjson at "$now" --argjson asked "$(( asked * 1000 ))" \
    --argjson total "$total" --argjson full "$full" --argjson swept "$swept" --argjson due "$due" \
    --argjson night "$lastnight" --argjson degraded "$degraded" --argjson last "$last" --argjson parked "$parked" \
    '{at: $at, asked: $asked, releases: $total, checked: $full, swept: $swept,
      due: $due, last_night: $night, degraded: $degraded, last_check: $last, parked: $parked,
      repairs: map(select(type == "object"))}' >"$out.tmp" 2>>"${LOG:-/dev/null}" && mv -f "$out.tmp" "$out"
}

# check-library — every release due for AIOStreams' full check, now (Dojo's "Check whole library")
check_library() {
  local db n
  mkdir -p "$ROOT/.state"
  date +%s >"$ROOT/.state/libcheck.asked"
  db=$(libcheck_db) || { warn "AIOStreams' database isn't there — is AIOStreams set up?"; return 0; }
  command -v sqlite3 >/dev/null || die "sqlite3 is missing — run ./bootstrap.sh once, it installs it"
  # due now, so AIOStreams' check works through all of them (a dead one is never checked again: left out)
  n=$(sqlite3 "$db" ".timeout 15000" "UPDATE usenet_library SET next_check_at = 0
        WHERE $LIBCHECK_MINE AND nzb_url IS NOT NULL; SELECT changes();" 2>>"$LOG") \
    || die "AIOStreams' database couldn't be changed (see $LOG) — nothing else was changed"
  ok "AIOStreams checks every part of all ${n:-0} releases, $(aiostreams_recheck_concurrency) at a time, starting within 5 minutes"
  libcheck_summary || true
}

# images_note — which image each container runs, with the time it was last seen: .state/images.tsv
images_note() {
  local f="$ROOT/.state/images.tsv"
  { docker ps -a --format '{{.Image}}' 2>/dev/null | awk -v t="$(date +%s)" '/:/ && !/^sha256:/ { print t "\t" $1 }'
    cat "$f" 2>/dev/null; } | awk -F'\t' '!seen[$2]++' >"$f.new" && mv -f "$f.new" "$f"
}

# images_old — images of ninjarr's apps that can go: not the ones it runs (or is about to, during an
# update), and not the one each app ran before, so "Go back" needs no download. Nobody else's images.
images_old() {
  local wanted
  wanted=$(compose --profile iptv --profile proxy --profile reports config --images 2>/dev/null) && [[ -n "$wanted" ]] || return 0
  docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | sort -Vr | awk -F'\t' '
    function repo(x) { sub(/:[^:\/]*$/, "", x); return x }
    FILENAME == ARGV[1] { want[$1] = 1; ours[repo($1)] = 1; next }
    FILENAME == ARGV[2] { seen[$2] = $1; next }
    /:<none>$/ || ($1 in want) || !(repo($1) in ours) { next }
    { n[++k] = $1; r = repo($1); if (!(r in prev) || seen[$1] + 0 > seen[prev[r]] + 0) prev[r] = $1 }      # newest version first
    END { for (i = 1; i <= k; i++) if (n[i] != prev[repo(n[i])]) print n[i] }' <(printf '%s\n' "$wanted") <(cat "$ROOT/.state/images.tsv" 2>/dev/null) -
}

# housekeeping — once a day, from host-status: app versions from before the last one (images_old), and
# Dojo's old build steps. What it freed goes to .state/housekeeping.json (Dojo → Server).
housekeeping() {
  local f="$ROOT/.state/housekeeping.json" now last before after root old
  command -v docker >/dev/null || return 0
  images_note || true
  now=$(date +%s)
  last=$(jq -r '.at // 0' "$f" 2>/dev/null || echo 0); [[ "$last" =~ ^[0-9]+$ ]] || last=0
  (( now - last >= 86400 )) || return 0
  root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) || return 0
  before=$(df -k --output=used "$root" 2>/dev/null | tail -n 1 | tr -d ' ')
  while IFS= read -r old; do
    docker image rm "$old" >>"${LOG:-/dev/null}" 2>&1 || true
  done < <(images_old || true)
  docker image prune -f --filter until=168h >>"${LOG:-/dev/null}" 2>&1 || true      # Dojo's own earlier builds
  docker builder prune -f --filter until=168h >>"${LOG:-/dev/null}" 2>&1 || true
  after=$(df -k --output=used "$root" 2>/dev/null | tail -n 1 | tr -d ' ')
  [[ "$before" =~ ^[0-9]+$ && "$after" =~ ^[0-9]+$ ]] || { before=0; after=0; }
  jq -n --argjson at "$now" --argjson freed "$(( before > after ? (before - after) / 1024 : 0 ))" \
    '{at: $at, freed_mb: $freed}' >"$f.tmp" && mv -f "$f.tmp" "$f"
}

# libcheck_schema — the columns of AIOStreams' library table this file reads and writes. Prints the
# missing ones; doctor fails on any, so an AIOStreams version that renames one doesn't pass the bot.
LIBCHECK_COLUMNS="nzb_hash name status origin nzb_url added_at last_checked_at next_check_at check_count arr_link protected"
libcheck_schema() {
  local db have c miss=()
  db=$(libcheck_db) || return 0
  have=" $(libcheck_q "$db" "SELECT name FROM pragma_table_info('usenet_library')" | tr '\n' ' ') "
  [[ "$have" == "  " ]] && { printf 'usenet_library'; return 0; }
  for c in $LIBCHECK_COLUMNS; do [[ "$have" == *" $c "* ]] || miss+=("$c"); done
  printf '%s' "${miss[*]}"
}

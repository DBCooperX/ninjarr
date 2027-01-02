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
# AIOStreams also lists some files too big: the episodes of a season pack posted as plain .mkv files
# (no RAR) get their size on usenet, which counts the encoding, some 3% more than the file holds.
# A player that asks for that missing end gets nothing back, waits and gives up playing the file as
# is (a TV then has it converted). libcheck_sizes reads each such file's MKV header, which says
# where the video really ends, and when the bytes past that are really empty, it sets AIOStreams'
# size for the file to that end.
#
# .state/libcheck.json   the numbers Dojo → Library shows
# .state/libcheck.asked  epoch s: the last "Check whole library"
# .state/libcheck.sizes  hash/index<TAB>size   library files looked at: not read again while AIOStreams' size stays
# .state/libcheck.sized  at<TAB>file<TAB>from<TAB>to   sizes set to the file's real end (30 days, for Dojo)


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

LIBCHECK_SIZES_PASS=200   # files read for their real size in one 5-minute pass at most

# libcheck_sizes DB — library files AIOStreams lists bigger than they are get their real size
libcheck_sizes() {
  local db=$1 f="$ROOT/.state/libcheck.sizes" log="$ROOT/.state/libcheck.sized" inuse sql
  local -A size=() key=() seen=() keep=()
  local k h i s t p e got n=0 fixed=0
  inuse=$(libcheck_inuse | grep -E '^[A-Za-z0-9]+$' | sed "s/.*/('&')/" | paste -sd, -)
  [[ -n "$inuse" ]] || return 0
  # files played from the release itself (not out of an archive, whose sizes are exact): hash/index, position, size
  sql="CREATE TEMP TABLE inuse (k TEXT PRIMARY KEY); INSERT OR IGNORE INTO inuse VALUES $inuse;
       SELECT l.nzb_hash || '/' || json_extract(j.value, '\$.index'), j.key, json_extract(j.value, '\$.size')
         FROM usenet_library l, json_each(l.files) j
        WHERE l.nzb_hash IN (SELECT k FROM inuse) AND l.status IN ('available', 'degraded')
          AND COALESCE(json_extract(j.value, '\$.path'), '') = ''
          AND json_type(j.value, '\$.index') = 'integer' AND json_type(j.value, '\$.size') = 'integer';"
  while IFS=$'\t' read -r k p s; do
    [[ "$p" =~ ^[0-9]+$ && "$s" =~ ^[0-9]+$ ]] && { size[$k]=$s; key[$k]=$p; }
  done < <(sqlite3 -readonly -separator $'\t' "$db" ".timeout 10000" "$sql" 2>>"${LOG:-/dev/null}")
  (( ${#size[@]} )) || return 0
  [[ -f "$f" ]] && while IFS=$'\t' read -r k s; do seen[$k]=$s; done <"$f"
  while IFS= read -r t; do
    [[ "$t" =~ /by-id/([A-Za-z0-9]+)/([0-9]+)/[^/]+$ ]] || continue
    k="${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
    [[ -n "${size[$k]:-}" ]] || continue
    s=${size[$k]}
    if [[ "${seen[$k]:-}" == "$s" ]] || (( n >= LIBCHECK_SIZES_PASS )); then keep[$k]=${seen[$k]:-}; continue; fi
    n=$((n + 1))
    p="$NINJARR_DATA/stream/${t#/mnt/}"
    e=$(cut_mkv_end "$p")
    # not an MKV, or it doesn't end before AIOStreams' size, or by far more than the encoding adds
    if [[ -z "$e" ]] || (( e >= s || e <= 0 || (s - e) * 100 > s * 6 )); then keep[$k]=$s; continue; fi
    # the last byte is there and the one after it isn't: that end is real (a failed read is tried next time)
    got=$(timeout 120 dd if="$p" iflag=skip_bytes,count_bytes skip=$((e - 1)) bs=2 count=2 status=none 2>/dev/null | wc -c) || continue
    (( got == 1 )) || { (( got == 2 )) && keep[$k]=$s; continue; }
    h=${k%/*}; i=${k#*/}
    if [[ "$(sqlite3 "$db" ".timeout 15000" "UPDATE usenet_library SET files = json_set(files, '\$[${key[$k]}].size', $e)
           WHERE nzb_hash = '$h' AND json_extract(files, '\$[${key[$k]}].index') = $i
             AND json_extract(files, '\$[${key[$k]}].size') = $s; SELECT changes();" 2>>"${LOG:-/dev/null}" </dev/null)" == 1 ]]; then
      log_row "$log" 30 "${t##*/}" "$s" "$e"
      keep[$k]=$e; fixed=$((fixed + 1))
    fi
  done < <(find "$NINJARR_DATA/library" -type l -printf '%l\n' 2>/dev/null | sort -u)
  # only what the library still points at is remembered
  for k in "${!keep[@]}"; do [[ -z "${keep[$k]}" ]] || printf '%s\t%s\n' "$k" "${keep[$k]}"; done >"$f.tmp"
  mv -f "$f.tmp" "$f"
  printf '%s' "$fixed"
}

# libcheck_summary — what AIOStreams' check did, for Dojo
libcheck_summary() {
  local db out now asked night window row recent parked sized
  db=$(libcheck_db) || return 0
  mkdir -p "$ROOT/.state"
  out="$ROOT/.state/libcheck.json"
  libcheck_park "$db" >/dev/null || true
  libcheck_sizes "$db" >/dev/null || true
  sized=$(rows_since "$ROOT/.state/libcheck.sized" 30 | wc -l)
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
    --argjson night "$lastnight" --argjson degraded "$degraded" --argjson last "$last" --argjson parked "$parked" --argjson sized "$sized" \
    '{at: $at, asked: $asked, releases: $total, checked: $full, swept: $swept,
      due: $due, last_night: $night, degraded: $degraded, last_check: $last, parked: $parked, sized: $sized,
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

# libcheck_schema — the columns of AIOStreams' library table this file reads and writes. Prints the
# missing ones; doctor fails on any, so an AIOStreams version that renames one doesn't pass the bot.
LIBCHECK_COLUMNS="nzb_hash name status files origin nzb_url added_at last_checked_at next_check_at check_count arr_link protected"
libcheck_schema() {
  local db have c miss=()
  db=$(libcheck_db) || return 0
  have=" $(libcheck_q "$db" "SELECT name FROM pragma_table_info('usenet_library')" | tr '\n' ' ') "
  [[ "$have" == "  " ]] && { printf 'usenet_library'; return 0; }
  for c in $LIBCHECK_COLUMNS; do [[ "$have" == *" $c "* ]] || miss+=("$c"); done
  printf '%s' "${miss[*]}"
}

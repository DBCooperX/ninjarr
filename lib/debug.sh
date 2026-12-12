# shellcheck shell=bash
# ninjarr — debug: everything every app says about one title, in one paste.
#
#   sudo ./bootstrap.sh debug "Firefly Wedding S01E10" [HOURS]
#   or Dojo → System → Maintenance → "Look into one movie or episode" (job: debug Words.Joined HOURS)
#
# Looks through the last HOURS (default 24) for the title, written with spaces, dots, dashes or
# underscores alike, case ignored:
#   the library file (link, where it plays from, size), Sonarr's and Radarr's queue (with the reason
#   an import waits) and history, the logs of AIOStreams, Sonarr, Radarr, Prowlarr and Bazarr (no
#   stack-trace lines), Emby's server log and which ffmpeg logs name it (converted or repackaged),
#   and ninjarr's own records (quick read, playback watcher, broken names, viewer reports, jobs).
# Reads only; changes nothing. Keys, passwords, user names, the domain, mail addresses and public
# IP addresses are blanked out, so the report is safe to paste. It's also kept in .ninjarr-debug.txt.
# A viewer's report (lib/reports.sh) gets the same, for the last 72 hours: Dojo → Stats → Files →
# "Copy details" on that report. The viewer never sees it.

DEBUG_LINES=40   # lines per source at most (the newest)

# dbg_pattern TEXT — an extended regex: the words in order, anything but letters and digits between
# them (spaces, dots, dashes, an apostrophe or nothing) and maybe a year, as release names add one
dbg_pattern() {
  local w out="" sep=""
  for w in $(tr -c 'A-Za-z0-9\n' ' ' <<<"$1"); do
    out+="$sep$w"; sep='([^A-Za-z0-9]+(19|20)[0-9]{2})?[^A-Za-z0-9]*'
  done
  printf '%s' "$out"
}

# dbg_secrets — every value in ninjarr.env that must not leave the VM, one per line, longest first
dbg_secrets() {
  local k v
  for k in "${ENV_KEYS[@]}"; do
    v=${!k:-}
    case "$k" in
      *KEY*|*PASS*|*TOKEN*|*SECRET*|*WEBHOOK*|*USER*|*EMAIL*|DOMAIN|IPTV_URL|IPTV_EPG_URL) printf '%s\n' "$v" ;;
      USENET_PROVIDERS|INDEXERS|PROXY_SITES) jq -r '.. | strings' <<<"$v" 2>/dev/null ;;
    esac
  done | awk 'length($0) >= 5' | awk '{ print length($0) "\t" $0 }' | sort -rn | cut -f2- | uniq
}

# dbg_scrub — stdin to stdout with the secrets, mail addresses, public IPs and api keys blanked
dbg_scrub() {
  local script="" s
  while IFS= read -r s; do
    s=$(sed 's/[][\.*^$/&()+?{}|]/\\&/g' <<<"$s")
    script+="s/$s/<hidden>/g;"
  done < <(dbg_secrets)
  sed -E "${script}"'
    s/([Aa]pi[_-]?[Kk]ey|[Tt]oken|[Pp]ass(word)?)(["'\'' ]*[:=]["'\'' ]*)[A-Za-z0-9._~+\/-]{6,}/\1\3<hidden>/g
    s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<mail>/g' \
  | awk '{
      out = ""; s = $0
      while (match(s, /[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/)) {
        ip = substr(s, RSTART, RLENGTH); split(ip, o, ".")
        keep = (o[1] == 10 || o[1] == 127 || (o[1] == 192 && o[2] == 168) || (o[1] == 172 && o[2] >= 16 && o[2] <= 31) || o[1] > 255)
        out = out substr(s, 1, RSTART - 1) (keep ? ip : "<ip>"); s = substr(s, RSTART + RLENGTH)
      }
      print out s
    }'
}

dbg_head() { printf '\n── %s\n' "$1"; }
# dbg_show — stdin, without stack traces, the newest DEBUG_LINES lines, or "(nothing)"
dbg_show() {
  local out
  out=$(grep -vE '^[[:space:]]+at |^[[:space:]]*--- End of' | cut -c1-600 | tail -n "$DEBUG_LINES")
  if [[ -n "$out" ]]; then printf '%s\n' "$out"; else printf '(nothing)\n'; fi
}

# dbg_arr APP PORT KEY PATTERN — the queue entries and history of this title
dbg_arr() {
  local app=$1 base="http://localhost:$2/api/v3" key=$3 pat=$4 q h
  [[ -n "$key" ]] || { printf '(%s: no API key in ninjarr.env)\n' "$app"; return 0; }
  q=$(curl -sS --max-time 20 -H "X-Api-Key: $key" "$base/queue?pageSize=1000&includeUnknownSeriesItems=true&includeUnknownMovieItems=true" 2>&1) \
    || { printf '(%s queue: %s)\n' "$app" "$q"; return 0; }
  printf '%s queue:\n' "$app"
  jq -r --arg p "$pat" '[.records[]? | select(.title | test($p; "i"))] |
      if length == 0 then "  (not in the queue)" else .[] |
      "  \(.title)\n    status \(.status) · \(.trackedDownloadStatus // "-") · \(.trackedDownloadState // "-") · left \(.sizeleft // 0) of \(.size // 0) bytes · added \(.added // "-")" +
      ([.statusMessages[]? | .messages[]?] | unique | map("\n    ! " + .) | join("")) +
      (if .errorMessage then "\n    error: \(.errorMessage)" else "" end) end' <<<"$q" 2>/dev/null \
    || printf '  (could not read the answer)\n'
  h=$(curl -sS --max-time 20 -H "X-Api-Key: $key" "$base/history?pageSize=500&sortKey=date&sortDirection=descending&includeSeries=true&includeEpisode=true&includeMovie=true" 2>/dev/null) || return 0
  printf '%s history (newest first):\n' "$app"
  # by the release's name, or by the show/film it is filed under (a wrong release keeps its own name)
  jq -r --arg p "$pat" 'def pad: tostring | if length < 2 then "0" + . else . end;
      [.records[]? | select(((.sourceTitle // "") | test($p; "i"))
        or (if .series then "\(.series.title) S\(.episode.seasonNumber // 0 | pad)E\(.episode.episodeNumber // 0 | pad)"
            elif .movie then "\(.movie.title) \(.movie.year // "")" else "" end | test($p; "i")))] | .[:15] |
      if length == 0 then "  (nothing)" else .[] |
      "  \(.date) \(.eventType) \(.sourceTitle)" +
      (if .data.reason then " — \(.data.reason)" elif .data.message then " — \(.data.message)" else "" end) end' <<<"$h" 2>/dev/null \
    || printf '  (could not read the answer)\n'
}

# debug_collect TEXT HOURS — the report on stdout, cleaned (also used for viewers' reports)
debug_collect() {
  local term=$1 hours=$2 pat since dir f c n
  pat=$(dbg_pattern "$term"); since="${hours}h"
  {
    set +e +o pipefail   # (a subshell) a source with nothing to say is no error
    printf 'ninjarr %s debug · "%s" · last %sh · %s (%s)\n' "$NINJARR_VERSION" "$term" "$hours" \
      "$(date -u '+%F %H:%M UTC')" "$(date '+%H:%M %Z')"

    dbg_head "Library (links named like it, where they play from)"
    for dir in "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies"; do
      [[ -d "$dir" ]] || continue
      find "$dir" -regextype posix-extended -iregex ".*$pat.*" \( -type l -o -type f \) -print0 2>/dev/null | head -z -n 30 |
        while IFS= read -r -d '' f; do
          c=$(readlink "$f" 2>/dev/null || printf 'real file')
          n=""; [[ "$c" == /mnt/aiostreams/* ]] && n="$NINJARR_DATA/stream/${c#/mnt/}"
          n=$(timeout 10 stat -L -c '%s bytes, changed %y' "${n:-$f}" 2>/dev/null | cut -d. -f1)
          printf '%s\n  → %s\n  %s\n' "${f#"$NINJARR_DATA"/}" "$c" "${n:-unreadable right now}"
        done
    done | dbg_show

    dbg_head "Sonarr";  dbg_arr Sonarr 8989 "${SONARR_API_KEY:-}" "$pat"
    dbg_head "Radarr";  dbg_arr Radarr 7878 "${RADARR_API_KEY:-}" "$pat"

    # AIOStreams names a release by its id and a file by its size, not by the title: look for those too
    local ids="" t
    for dir in "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies"; do
      [[ -d "$dir" ]] || continue
      while IFS= read -r -d '' f; do
        t=$(readlink "$f" 2>/dev/null) || continue
        [[ "$t" =~ /by-id/([0-9a-f]{8,}) ]] && ids+="|${BASH_REMATCH[1]}"
        [[ "$t" == /mnt/aiostreams/* ]] && n=$(timeout 10 stat -Lc %s "$NINJARR_DATA/stream/${t#/mnt/}" 2>/dev/null) && ids+="|Some\\($n\\)|\"size\":$n"
      done < <(find "$dir" -regextype posix-extended -iregex ".*$pat.*" -type l -print0 2>/dev/null | head -z -n 10)
    done
    for c in aiostreams sonarr radarr prowlarr bazarr; do
      dbg_head "docker logs $c (last ${hours}h)"
      if docker inspect "$c" >/dev/null 2>&1; then
        if [[ $c == aiostreams ]]; then docker logs --since "$since" "$c" 2>&1 | grep -iE -- "$pat$ids" | dbg_show
        else docker logs --since "$since" "$c" 2>&1 | grep -iE -- "$pat" | dbg_show; fi
      else printf '(not running here)\n'; fi
    done

    dir="$NINJARR_DATA/appdata/bazarr/config/log"
    dbg_head "Bazarr log file"
    find "$dir" -maxdepth 1 -type f -mmin "-$(( hours * 60 ))" -print0 2>/dev/null \
      | xargs -0 -r grep -hiE -- "$pat" 2>/dev/null | dbg_show

    dir="$NINJARR_DATA/appdata/emby/logs"
    dbg_head "Emby server log"
    find "$dir" -maxdepth 1 -name 'embyserver*.txt' -mmin "-$(( hours * 60 ))" -print0 2>/dev/null \
      | xargs -0 -r ls -tr 2>/dev/null | tr '\n' '\0' | xargs -0 -r grep -hiE -- "$pat" 2>/dev/null | dbg_show
    dbg_head "Emby ffmpeg logs that name it (transcode = converted, remux/directstream = repackaged)"
    find "$dir" -maxdepth 1 -name 'ffmpeg-*.txt' -mmin "-$(( hours * 60 ))" -print0 2>/dev/null \
      | xargs -0 -r grep -liE -- "$pat" 2>/dev/null | while IFS= read -r f; do
          printf '%s  %s\n' "$(date -r "$f" '+%F %H:%M')" "$(basename "$f")"
        done | sort | dbg_show

    dbg_head "ninjarr's own records"
    for f in "$ROOT"/.state/cutcheck.{tsv,review,suspect,holes,checked} "$ROOT"/.state/namefix.{tsv,pending} \
             "$ROOT"/.state/libcheck.json "$ROOT/.ninjarr-jobs.log" "$ROOT/.ninjarr-reports.log"; do
      [[ -f "$f" ]] || continue
      grep -iE -- "$pat" "$f" 2>/dev/null | tail -n 8 | while IFS= read -r c; do
        # a line that starts with a time in seconds gets a readable one
        if [[ "$c" =~ ^([0-9]{10})(.*)$ ]]; then printf -v c '%(%F %H:%M)T%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"; fi
        printf '%s: %s\n' "${f#"$ROOT"/}" "${c//$'\t'/  }"
      done
    done | dbg_show
    if [[ -d "$ROOT/.state/reports" ]]; then
      dbg_head "Viewer reports"
      grep -liE -- "$pat" "$ROOT"/.state/reports/out/*.json 2>/dev/null | while IFS= read -r f; do
        printf '%s: %s\n' "${f#"$ROOT"/}" "$(jq -c '{at: (.at | todate), kind, status, verdict, findings: [.findings[]?.code]}' "$f" 2>/dev/null || head -c 400 "$f")"
      done | dbg_show
    fi
    printf '\n(end of report)\n'
  } 2>&1 | dbg_scrub
}

debug_title() { # debug_title TEXT [HOURS]
  local term=${1:-} hours=${2:-24} out="$ROOT/.ninjarr-debug.txt"
  [[ -n "$term" ]] || die "debug what? ./bootstrap.sh debug \"Show Name S01E02\" [HOURS] — or a movie's name"
  [[ "$hours" =~ ^[0-9]{1,4}$ ]] || die "HOURS is a number, e.g. 48"
  [[ $EUID -eq 0 ]] || die "run it with sudo (it reads the apps' logs)"
  [[ -n "$(dbg_pattern "$term")" ]] || die "nothing to look for in \"$term\""
  : >"$out"; chmod 600 "$out"
  debug_collect "$term" "$hours" | tee "$out"
  printf '\n(kept in %s — sudo cat %s)\n' "${out#"$ROOT"/}" "$out"
}

# debug_for_report ID — the same report for a viewer's report, kept where only Dojo reads it
# (.state/reports/details/<id>.txt; the page's own container sees queue/ and out/ only)
debug_for_report() {
  local id=$1 title term
  [[ "$id" =~ ^[0-9a-f]{16}$ ]] || return 1
  title=$(jq -r '.title // ""' "$REPORTS_DIR/out/$id.json" 2>/dev/null)
  # "Show S01E02 · Episode name" → "Show S01E02"; "Movie (2016)" → "Movie"
  term=$(sed -E 's/ · .*$//; s/ \([0-9]{4}\)$//' <<<"$title")
  [[ -n "$(dbg_pattern "$term")" && "$term" != "–" ]] || return 1
  mkdir -p "$REPORTS_DIR/details"; chmod 700 "$REPORTS_DIR/details"
  debug_collect "$term" 72 >"$REPORTS_DIR/details/$id.txt" 2>/dev/null || true
  chmod 644 "$REPORTS_DIR/details/$id.txt"
}

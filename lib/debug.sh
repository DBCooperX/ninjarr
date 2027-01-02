# shellcheck shell=bash
# ninjarr — debug: everything every app says about one title, in one paste.
#
#   sudo ./bootstrap.sh debug "Firefly Wedding S01E10" [HOURS]
#   or Dojo → Server → Tools → "Look into one movie or episode" (job: debug Words.Joined HOURS)
#
# Looks through the last HOURS (default 24) for the title, written with spaces, dots, dashes or
# underscores alike, case ignored, and under every other name it goes by: typed in English, in
# German (as Emby may show it) or as a release name, it's matched to its Sonarr series or Radarr movie
# first (titles, alternate titles, Emby's names and ids, the release a library link plays from), and
# all of their names are looked for:
#   the library file (link, where it plays from, size), Sonarr's and Radarr's queue (with the reason
#   an import waits) and history, the logs of AIOStreams, Sonarr, Radarr, Prowlarr and Bazarr (no
#   stack-trace lines), Emby's server log and which ffmpeg logs name it (converted or repackaged),
#   and ninjarr's own records (playback watcher, full reads, broken names, viewer reports, jobs).
# Reads only; changes nothing. Keys, passwords, the domain, mail addresses, public IP addresses (IPv4
# and IPv6) and the names of the people who watch and of their devices are blanked out, so the report
# is safe to paste. It's also kept in .ninjarr-debug.txt.
# A viewer's report (lib/reports.sh) gets the same, for the last 72 hours: Dojo → Library →
# "Copy details" on that report. The viewer never sees it.

DEBUG_LINES=40   # lines per source at most (the newest)

# dbg_pattern TEXT — an extended regex: the words in order, anything but letters and digits between
# them (spaces, dots, dashes, an apostrophe or nothing) and maybe a year, as release names add one.
# An umlaut matches itself, its two-letter spelling or the bare vowel ("Brücke": Bruecke, Brucke).
dbg_pattern() {
  local w out="" sep="" t
  t=$(sed 's/ä/QQAE/g; s/Ä/QQAE/g; s/ö/QQOE/g; s/Ö/QQOE/g; s/ü/QQUE/g; s/Ü/QQUE/g; s/ß/QQSS/g' <<<"$1")
  for w in $(tr -c 'A-Za-z0-9\n' ' ' <<<"$t"); do
    out+="$sep$w"; sep='([^A-Za-z0-9]+(19|20)[0-9]{2})?[^A-Za-z0-9]*'
  done
  out=${out//QQAE/(ae|ä|a)}; out=${out//QQOE/(oe|ö|o)}; out=${out//QQUE/(ue|ü|u)}; out=${out//QQSS/(ss|ß)}
  printf '%s' "$out"
}

# dbg_split TEXT — the name, a tab, and the rest: the episode ("S01E02", "S01") and what follows it
dbg_split() {
  local name
  name=$(sed -E 's/[^A-Za-z0-9]+[Ss][0-9]{1,2}([Ee][0-9]{1,3})?([^A-Za-z0-9].*)?$//' <<<"$1")
  printf '%s\t%s\n' "$name" "${1:${#name}}"
}

# dbg_resolve NAME EMBY SONARR RADARR [FOLDER…] — every name the title goes by, one per line: the
# Sonarr series, Radarr movie and Emby item whose name (title, alternate or original title) is NAME
# or one of the library FOLDERs, and those that share an id with them (the TVDB, TMDB or IMDb id),
# so a German name in Emby leads to the English one in Sonarr and the other way round. EMBY, SONARR
# and RADARR are files with each app's answer (a missing or empty one is skipped): read from files,
# as a big library's list is too long to pass as an argument. Pure (jq).
dbg_resolve() {
  local name=$1 emby=$2 sonarr=$3 radarr=$4 f; shift 4
  for f in emby sonarr radarr; do jq -e . "${!f}" >/dev/null 2>&1 || printf -v "$f" /dev/null; done
  jq -rn --arg name "$name" --slurpfile emby "$emby" --slurpfile sonarr "$sonarr" --slurpfile radarr "$radarr" --args '
    ($emby[0] // null) as $emby | ($sonarr[0] // null) as $sonarr | ($radarr[0] // null) as $radarr |
    def norm: gsub("[äÄ]"; "ae") | gsub("[öÖ]"; "oe") | gsub("[üÜ]"; "ue") | gsub("ß"; "ss")
              | ascii_downcase | gsub("[^a-z0-9]"; "");
    def bare: sub("\\s*\\(\\d{4}\\)\\s*$"; "");          # "Film (2016)" → "Film"
    def ids($kind; $o): [($o | to_entries[] | select(.value != null and .value != 0 and .value != "")
                          | "\($kind):\(.key):\(.value | tostring | ascii_downcase)")];
    def arr: if type == "array" then . else [] end;
    ( [$sonarr | arr | .[] | {names: ([.title] + [.alternateTitles[]?.title]),
          ids: ids("tv"; {tvdb: .tvdbId, tmdb: .tmdbId, imdb: .imdbId})}]
    + [$radarr | arr | .[] | {names: ([.title, .originalTitle] + [.alternateTitles[]?.title]),
          ids: ids("movie"; {tmdb: .tmdbId, imdb: .imdbId})}]
    + [($emby | if type == "object" then .Items else [] end | arr)[] | select(.Type == "Series" or .Type == "Movie")
        | {names: [.Name, .OriginalTitle],
           ids: ids(if .Type == "Series" then "tv" else "movie" end; (.ProviderIds // {}) | with_entries(.key |= ascii_downcase))}]
    ) | map(.names |= map(select(type == "string" and length > 0)) | .keys = (.names | map(bare | norm))) as $items
    | ([$name, $ARGS.positional[]] | map(bare | norm) | map(select(length > 0))) as $want
    | ($want | map(sub("(19|20)[0-9]{2}$"; "")) | map(select(length > 0))) as $want2
    # first by name, then by the ids of what that found (twice: Emby ↔ Sonarr/Radarr both ways)
    | [$items[] | select(any(.keys[]; IN(($want + $want2)[])))] as $hit1
    | [$hit1[].ids[]] as $id1 | [$items[] | select(any(.ids[]; IN($id1[])))] as $hit2
    | [$hit2[].ids[]] as $id2 | [$items[] | select(any(.ids[]; IN($id2[])))] as $hit3
    | [($hit1 + $hit3)[] | .names[] | bare] | unique_by(norm) | .[] | select(norm | length >= 2)' "$@"
}

# dbg_names TEXT — every other name the title goes by (dbg_resolve), from the apps and the library.
# Never fails: a source that doesn't answer is left out.
dbg_names() {
  local name rest pat dir f tmp folders=()
  IFS=$'\t' read -r name rest < <(dbg_split "$1")
  [[ -n "$(dbg_pattern "$name")" ]] || return 0
  pat=$(dbg_pattern "$1")
  # a release name: the library link that plays from it is filed under the show's or film's folder
  for dir in "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies"; do
    [[ -d "$dir" ]] || continue
    while IFS= read -r f; do folders+=("$f"); done < <(find "$dir" -mindepth 2 -type l -printf '%P\t%l\n' 2>/dev/null \
      | grep -iE -- "$pat" | cut -f1 | cut -d/ -f1 | sort -u | head -n 3 || true)
  done
  tmp=$(mktemp -d) || return 0
  if [[ -n "${EMBY_API_KEY:-}" ]]; then
    curl -sS --max-time 20 -o "$tmp/emby" -H "X-Emby-Token: $EMBY_API_KEY" \
      "${EMBY:-http://localhost:8096/emby}/Items?Recursive=true&IncludeItemTypes=Series,Movie&Fields=ProviderIds,OriginalTitle" 2>/dev/null || true
  fi
  if [[ -n "${SONARR_API_KEY:-}" ]]; then
    curl -sS --max-time 20 -o "$tmp/sonarr" -H "X-Api-Key: $SONARR_API_KEY" "http://localhost:8989/api/v3/series" 2>/dev/null || true
  fi
  if [[ -n "${RADARR_API_KEY:-}" ]]; then
    curl -sS --max-time 20 -o "$tmp/radarr" -H "X-Api-Key: $RADARR_API_KEY" "http://localhost:7878/api/v3/movie" 2>/dev/null || true
  fi
  # each name once, and not the one typed
  { printf '%s\n' "$name" "${folders[@]}"; dbg_resolve "$name" "$tmp/emby" "$tmp/sonarr" "$tmp/radarr" "${folders[@]}" || true; } \
    | awk 'NF { k = tolower($0); sub(/[[:space:]]*\([0-9][0-9][0-9][0-9]\)[[:space:]]*$/, "", k); gsub(/[^a-z0-9]/, "", k)
                if (k != "" && !(k in seen)) { seen[k] = 1; if (NR > 1) print } }'
  rm -rf "$tmp"
}

# dbg_patterns TEXT [NAME…] — one regex for TEXT and the same episode under each other NAME
dbg_patterns() {
  local term=$1 name rest n p out seen=$'\n'; shift
  IFS=$'\t' read -r name rest < <(dbg_split "$term")
  for n in "$name" "$@"; do
    p=$(dbg_pattern "$n$rest")
    [[ -n "$p" && "$seen" != *$'\n'"${p,,}"$'\n'* ]] || continue
    seen+="${p,,}"$'\n'; out+="${out:+|}$p"
  done
  printf '(%s)' "$out"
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

# dbg_people — the names of everyone who watches and of their devices, one per line, longest first,
# from Emby, Seerr and the viewers' reports. Fails when Emby didn't answer. A device that only carries
# its make ("Chrome Android", "Samsung Smart TV") says nothing about anyone and helps, so it stays.
dbg_people() {
  local users devices rc=0 h="X-Emby-Token: ${EMBY_API_KEY:-}" base=${EMBY:-http://localhost:8096/emby}
  users=$(curl -sSf --max-time 20 -H "$h" "$base/Users" 2>/dev/null) || rc=1
  devices=$(curl -sSf --max-time 20 -H "$h" "$base/Devices" 2>/dev/null) || rc=1
  {
    jq -r '.[]? | .Name // empty' <<<"$users" 2>/dev/null
    jq -r '.Items[]? | (.LastUserName // empty), (.Name // empty), (.CustomName // empty)' <<<"$devices" 2>/dev/null
    if [[ -f "${NINJARR_DATA:-}/appdata/seerr/settings.json" ]]; then
      curl -sSf --max-time 20 -H "X-Api-Key: $(jq -r '.main.apiKey // ""' "$NINJARR_DATA/appdata/seerr/settings.json" 2>/dev/null)" \
        "http://localhost:5055/api/v1/user?take=200" 2>/dev/null \
        | jq -r '.results[]? | (.displayName, .username, .jellyfinUsername) // empty' 2>/dev/null
    fi
    [[ ! -d "$ROOT/.state/reports/out" ]] || find "$ROOT/.state/reports/out" -name '*.json' -exec jq -r '.name // empty' {} + 2>/dev/null
  } | awk '
    BEGIN { n = split("chrome firefox safari edge opera browser web android ios ipados iphone ipad windows mac macos macbook linux tv smart samsung lg sony philips panasonic hisense tcl xiaomi apple roku fire firetv stick shield nvidia google chromecast tablet phone mobile emby kodi client app dlna infuse pc desktop laptop", w, " "); for (i = 1; i <= n; i++) plain[w[i]] = 1 }
    length($0) >= 3 {
      own = 0; m = split(tolower($0), p, /[^a-z0-9]+/)
      for (i = 1; i <= m; i++) if (p[i] != "" && p[i] !~ /^[0-9]+$/ && !(p[i] in plain)) own = 1
      if (own) print length($0) "\t" $0
    }' | sort -u | sort -rn | cut -f2-
  return $rc
}

# dbg_scrub [PEOPLE] — stdin to stdout with the secrets, the names in the file PEOPLE (dbg_people),
# mail addresses, public IPs and api keys blanked
dbg_scrub() {
  local script="" s a b
  while IFS= read -r s; do
    s=$(sed 's/[][\.*^$/&()+?{}|]/\\&/g' <<<"$s")
    script+="s/$s/<hidden>/g;"
  done < <(dbg_secrets)
  while IFS= read -r s; do
    a=""; b=""; [[ "$s" == [A-Za-z0-9]* ]] && a='\b'; [[ "$s" == *[A-Za-z0-9] ]] && b='\b'
    s=$(sed 's/[][\.*^$/&()+?{}|]/\\&/g' <<<"$s")
    script+="s/$a$s$b/<person>/gI;"
  done < <([[ -z "${1:-}" ]] || cat "$1")
  sed -E "${script}"'
    s/([Aa]pi[_-]?[Kk]ey|[Tt]oken|[Pp]ass(word)?)(["'\'' ]*[:=]["'\'' ]*)[A-Za-z0-9._~+\/-]{6,}/\1\3<hidden>/g
    s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<mail>/g
    s/(^|[^0-9A-Za-z:])[23][0-9A-Fa-f]{3}(:[0-9A-Fa-f]{0,4}){2,7}/\1<ip>/g' \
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
  local term=$1 hours=$2 pat since dir f c n aka=() people sure=1
  people=$(mktemp) || return 1
  dbg_people >"$people" 2>/dev/null || sure=0
  while IFS= read -r n; do aka+=("$n"); done < <(dbg_names "$term" 2>/dev/null | head -n 12)
  pat=$(dbg_patterns "$term" "${aka[@]}"); since="${hours}h"
  {
    set +e +o pipefail   # (a subshell) a source with nothing to say is no error
    printf 'ninjarr %s debug · "%s" · last %sh · %s (%s)\n' "$NINJARR_VERSION" "$term" "$hours" \
      "$(date -u '+%F %H:%M UTC')" "$(date '+%H:%M %Z')"
    if (( ${#aka[@]} )); then
      printf 'Also looked for: %s\n' "$(printf '%s\n' "${aka[@]}" | paste -sd'|' | sed 's/|/ · /g')"
    else
      printf 'Also looked for: (no other name found in Sonarr, Radarr, Emby or the library)\n'
    fi
    (( sure )) || printf "! Emby didn't answer, so viewers' names may still be in here: look through it before you paste it.\n"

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
    for f in "$ROOT"/.state/cutcheck.{tsv,review,verified,checked} "$ROOT"/.state/namefix.{tsv,pending} \
             "$ROOT"/.state/libcheck.{json,sized} "$ROOT/.ninjarr-jobs.log" "$ROOT/.ninjarr-reports.log"; do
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
  } 2>&1 | dbg_scrub "$people"
  rm -f "$people"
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

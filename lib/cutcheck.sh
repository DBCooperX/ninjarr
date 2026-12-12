# shellcheck shell=bash
# ninjarr — episodes and movies that stop early.
#
# Some releases are damaged on usenet: pieces in the middle are gone. AIOStreams fills what it can,
# but past a bad spot it can lose track of the video and serve nothing more, while the file still
# shows its full size. Emby plays the first minutes, reaches that early end and jumps to the end of
# the episode. Sonarr and Radarr never hear of it, so the broken copy stays. From the host-status
# timer (every 5 minutes) a few library files at a time get a quick read at the start, the middle
# and the end (1 MB each; an MKV's end is taken from its header, as AIOStreams can report it
# bigger than it is). AIOStreams' newer engine serves a gap as zeros instead of ending the
# file, so a solid block of zeros (256 KB or more) counts too. A file that stops early, on two looks at least
# 10 minutes apart, is then read in full in the background (see "Full read" below): a quick read can
# be wrong (good video holds zeros too), so it replaces nothing on its own. When the full read can't
# settle it, the file waits for you on Dojo → Stats → Files. "Replace" (job replace-file) marks its release
# failed in Sonarr/Radarr (which blocklists it), takes the file out of the library and searches for
# another release; "Keep" (job keep-file) leaves it be. Every file is looked at again after 30 days,
# or right after "Check whole library" (lib/libcheck.sh).
#
# .state/cutcheck.checked  at<TAB>ok|unreadable|review|replaced|manual<TAB>path<TAB>target
#                          (library links looked at, with where each pointed: a link that points
#                          somewhere else now — a replaced file under the same name — is looked at
#                          again; unreadable: again in a day)
# .state/cutcheck.suspect  first-at<TAB>path   (stopped early once, looked at again before replacing)
# .state/cutcheck.review   at<TAB>id<TAB>path<TAB>target   (stopped early on two looks; waits for you)
# .state/cutcheck.failed   app grabId   (grabs marked failed, so a season pack is marked once)
# .state/cutcheck.tsv      at<TAB>app<TAB>replaced|manual<TAB>title<TAB>file[<TAB>playback|report|fullread]   (for Dojo, 30 days)
# .state/cutcheck.days     day<TAB>checked<TAB>stopped-early   (for Dojo, 30 days)
# .state/cutcheck.json     the last pass and the library's numbers (for Dojo → Stats → Files)
# .state/cutcheck.holes    first-at<TAB>path<TAB>offset   (zeros AIOStreams served while someone watched)
# .state/cutcheck.logat    up to when AIOStreams' log was read
#
# Damage while playing: a release can have every part on usenet and still hold a few KB of zeros
# (a part that exists but is broken). AIOStreams' full check asks whether each part exists, so it
# passes; the quick read rarely lands on so small a hole. But when someone plays it, AIOStreams
# logs "hole fill serves damage as it is from N … bad element id … 000…" — with the file's size,
# not its name. ninjarr reads that log every 5 minutes, finds the library file of that size,
# reads the bytes at M, and if they're still zeros, looks again 10 minutes later and replaces it like a
# file that stops early, on its own: zeros that broke a playback are damage for sure.

CUTCHECK_PASS=40         # files looked at per 5-minute pass
CUTCHECK_PER_RUN=$CUTCHECK_PASS
CUTCHECK_SECONDS=90      # and no longer than this
CUTCHECK_AGAIN=2592000   # each file again after 30 days
CUTCHECK_CONFIRM=600     # stops early on two looks this far apart before anything is replaced
CUTCHECK_MAX_DAY=10      # releases replaced a day at most (a season pack is one); more wait a day

cut_say() { [[ -n "${CUT_SAY:-}" ]] && "${2:-info}" "$1" >&2; return 0; }

# cut_target LINK — the host path a library link plays from (only links into AIOStreams' library)
cut_target() {
  local t; t=$(readlink "$1") || return 1
  [[ "$t" == /mnt/aiostreams/* ]] || return 1
  printf '%s' "$NINJARR_DATA/stream/${t#/mnt/}"
}

# cut_probe FILE — 0 plays to the end, 1 stops early or has a gap, 2 can't tell now (AIOStreams busy
# or away). A gap: AIOStreams' newer engine serves the parts it couldn't get as zeros instead of
# ending the file. Video is packed data, with hardly a zero byte in a row: a read that's half zeros
# or more landed in a gap.
# cut_mkv_end FILE — where an MKV's video really ends, from its header (the Segment's size); empty
# when it isn't an MKV or the size is open. AIOStreams can report a file bigger than that (a
# season pack: 160 MB more on a 5.3 GB episode), and past the real end there's nothing to read.
cut_mkv_end() {
  local h pre p b n v open k c
  h=$(timeout 60 dd if="$1" bs=4096 count=1 status=none 2>/dev/null | od -An -v -tx1 | tr -d ' \n')
  [[ "${h:0:8}" == 1a45dfa3 && "$h" == *18538067* ]] || return 0
  pre=${h%%18538067*}
  (( ${#pre} % 2 == 0 )) || return 0
  p=$(( ${#pre} / 2 + 4 ))                       # the size field's first byte
  b=$(( 16#${h:p*2:2} )); (( b )) || return 0
  n=1; while (( n <= 8 && !(b & (128 >> (n - 1))) )); do n=$((n + 1)); done
  (( n <= 8 )) || return 0
  v=$(( b & (255 >> n) )); open=$(( v == (255 >> n) ))
  for (( k = 1; k < n; k++ )); do
    c=$(( 16#${h:(p+k)*2:2} )); v=$(( v * 256 + c )); (( c == 255 )) || open=0
  done
  (( open )) || printf '%s' $(( p + n + v ))
}

# cut_zero_run FILE — 0 when FILE (a 1 MB read) holds a solid block of 256 KB or more of zeros:
# what AIOStreams serves for a missing piece. Video has plenty of zero bytes scattered through it
# (a good episode's last MB was 82% zeros, without a single 4 KB run), so counting them misleads.
cut_zero_run() {
  local k run=0 n
  for (( k = 0; k < 16; k++ )); do
    n=$(dd if="$1" bs=65536 skip="$k" count=1 status=none 2>/dev/null | tr -d '\0' | wc -c)
    if (( n == 0 )) && [[ $(dd if="$1" bs=65536 skip="$k" count=1 status=none 2>/dev/null | wc -c) -eq 65536 ]]; then
      run=$((run + 1)); (( run >= 4 )) && return 0
    else run=0; fi
  done
  return 1
}

cut_probe() {
  local f=$1 s mb o n z buf e
  s=$(stat -Lc %s "$f" 2>/dev/null) || return 2
  e=$(cut_mkv_end "$f")
  [[ "$e" =~ ^[0-9]+$ ]] && (( e > 8388608 && e < s )) && s=$e
  mb=$((s / 1048576))
  (( mb >= 8 )) || return 0
  buf=$(mktemp) || return 2
  for o in 0 $((mb / 2)) $((mb - 2)); do
    if ! timeout 60 dd if="$f" of="$buf" bs=1M skip="$o" count=1 status=none 2>/dev/null; then rm -f "$buf"; return 2; fi
    n=$(stat -c %s "$buf")
    if (( n == 0 )); then
      rm -f "$buf"
      (( o == 0 )) && return 2          # not even the start: AIOStreams trouble, not this file
      return 1
    fi
    if (( n >= 262144 )) && cut_zero_run "$buf"; then rm -f "$buf"; return 1; fi
  done
  rm -f "$buf"
  return 0
}

cut_log() { # cut_log APP replaced|manual TITLE FILE [playback] — playback: found while someone watched
  local f="$ROOT/.state/cutcheck.tsv" cut
  cut=$(date -d '30 days ago' +%s)
  { [[ ! -f "$f" ]] || awk -F'\t' -v c="$cut" '$1 >= c' "$f"
    printf '%s\t%s\t%s\t%s\t%s%s\n' "$(date +%s)" "$1" "$2" "${3//$'\t'/ }" "${4//$'\t'/ }" "${5:+$'\t'$5}"; } >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

cut_replaced_today() { # cut_replaced_today [playback] — releases replaced in 24 h (only the watcher's)
  awk -F'\t' -v c="$(( $(date +%s) - 86400 ))" -v by="${1:-}" '$1 >= c && $3 == "replaced" && (by == "" || $6 == by) && !seen[$4]++' "$ROOT/.state/cutcheck.tsv" 2>/dev/null | wc -l
}

# cut_replace LINK — prints "replaced|manual|gone<TAB>title<TAB>app"; fails when the app can't be asked
cut_replace() {
  local link=$1 search=${2:-search} p app media fid eps='[]' hist grab gid title
  p="/library/${link#"$NINJARR_DATA/library/"}"
  case $p in /library/tv/*) app=sonarr ;; /library/movies/*) app=radarr ;; *) return 1 ;; esac
  arr_use "$app"
  [[ -n "${API_KEY:-}" ]] || return 1
  if [[ $app == sonarr ]]; then
    media=$(api GET "$BASE/series" | jq -r --arg p "$p" 'first(.[] | select(.path as $s | $p | startswith($s + "/")) | .id) // empty') || return 1
    [[ -n "$media" ]] || { printf 'gone\t%s\t%s\n' "${link##*/}" "$app"; return 0; }
    fid=$(api GET "$BASE/episodefile?seriesId=$media" | jq -r --arg p "$p" 'first(.[] | select(.path == $p) | .id) // empty') || return 1
    [[ -n "$fid" ]] || { printf 'gone\t%s\t%s\n' "${link##*/}" "$app"; return 0; }
    eps=$(api GET "$BASE/episode?seriesId=$media" | jq -c --argjson f "$fid" '[.[] | select(.episodeFileId == $f) | .id]') || return 1
    hist=$(api GET "$BASE/history/series?seriesId=$media") || return 1
  else
    media=$(api GET "$BASE/movie" | jq -r --arg p "$p" 'first(.[] | select(.movieFile.path? == $p) | "\(.id) \(.movieFile.id)") // empty') || return 1
    [[ -n "$media" ]] || { printf 'gone\t%s\t%s\n' "${link##*/}" "$app"; return 0; }
    fid=${media#* }; media=${media%% *}
    hist=$(api GET "$BASE/history/movie?movieId=$media") || return 1
  fi
  # the grab this file came from: by its import's download id, else the newest grab of its episodes
  grab=$(jq -c --arg p "$p" --argjson eps "$eps" '
    (map(select(.eventType == "downloadFolderImported" and .data.importedPath? == $p)) | max_by(.date) | .downloadId?) as $d
    | map(select(.eventType == "grabbed")) as $g
    | ($g | map(select($d != null and .downloadId == $d))) as $m
    | (if ($m | length) > 0 then $m else $g | map(select(($eps | length) == 0 or (.episodeId as $e | $eps | index($e) != null))) end)
    | max_by(.date) // empty | {id, title: .sourceTitle}' <<<"$hist") || grab=""
  title=$(jq -r '.title // empty' <<<"${grab:-null}" 2>/dev/null || true); [[ -n "$title" ]] || title=${link##*/}
  gid=$(jq -r '.id // empty' <<<"${grab:-null}" 2>/dev/null || true)
  # without the grab the release can't be blocklisted, and a search would likely take it again
  [[ "$gid" =~ ^[0-9]+$ ]] || { printf 'manual\t%s\t%s\n' "$title" "$app"; return 0; }
  # a season pack: its first episode that stops early marks the grab failed, the others follow it
  local failed="$ROOT/.state/cutcheck.failed"
  if ! grep -qsx "$app $gid" "$failed"; then
    api POST "$BASE/history/failed/$gid" >/dev/null || { printf 'manual\t%s\t%s\n' "$title" "$app"; return 0; }
    printf '%s %s\n' "$app" "$gid" >>"$failed"
  fi
  if [[ $app == sonarr ]]; then
    api DELETE "$BASE/episodefile/$fid" >/dev/null || return 1
    [[ $search == nosearch ]] || api POST "$BASE/command" "$(jq -nc --argjson e "$eps" '{name: "EpisodeSearch", episodeIds: $e}')" >/dev/null || true
  else
    api DELETE "$BASE/moviefile/$fid" >/dev/null || return 1
    api POST "$BASE/command" "{\"name\":\"MoviesSearch\",\"movieIds\":[$media]}" >/dev/null || true
  fi
  printf 'replaced\t%s\t%s\n' "$title" "$app"
}

# cut_replace_scope LINK episode|season|series — cut_replace for one episode, or for every episode
# file of its season or series (a viewer who knows the whole season is bad). Each file's release is
# blocklisted once (a pack only once), the files go, and one season or series search follows, so
# Sonarr can take a whole new pack. Prints cut_replace's line for every file (link appended as a
# 4th field). A movie is always one file.
cut_replace_scope() {
  local link=$1 scope=${2:-episode} p sid sn files f l out n=0
  p="/library/${link#"$NINJARR_DATA/library/"}"
  if [[ $scope == episode || $p != /library/tv/* ]]; then
    out=$(cut_replace "$link") || return 1
    printf '%s\t%s\n' "$out" "$link"; return 0
  fi
  arr_use sonarr
  [[ -n "${API_KEY:-}" ]] || return 1
  sid=$(api GET "$BASE/series" | jq -r --arg p "$p" 'first(.[] | select(.path as $s | $p | startswith($s + "/")) | .id) // empty') || return 1
  [[ -n "$sid" ]] || { printf 'gone\t%s\tsonarr\t%s\n' "${link##*/}" "$link"; return 0; }
  files=$(api GET "$BASE/episodefile?seriesId=$sid") || return 1
  sn=$(jq -r --arg p "$p" 'first(.[] | select(.path == $p) | .seasonNumber) // empty' <<<"$files")
  [[ -n "$sn" ]] || { printf 'gone\t%s\tsonarr\t%s\n' "${link##*/}" "$link"; return 0; }
  while IFS= read -r f; do
    [[ "$f" == /library/tv/* && "$f" != *..* ]] || continue
    l="$NINJARR_DATA$f"
    [[ -L "$l" ]] || continue
    out=$(cut_replace "$l" nosearch) || out="failed"$'\t'"${l##*/}"$'\t'sonarr
    printf '%s\t%s\n' "$out" "$l"
    [[ $out == replaced* ]] && n=$(( n + 1 ))
  done < <(jq -r --arg s "$scope" --argjson n "$sn" '.[] | select($s == "series" or .seasonNumber == $n) | .path' <<<"$files")
  arr_use sonarr
  if (( n > 0 )); then
    if [[ $scope == season ]]; then
      api POST "$BASE/command" "$(jq -nc --argjson s "$sid" --argjson n "$sn" '{name: "SeasonSearch", seriesId: $s, seasonNumber: $n}')" >/dev/null || true
    else
      api POST "$BASE/command" "$(jq -nc --argjson s "$sid" '{name: "SeriesSearch", seriesId: $s}')" >/dev/null || true
    fi
  fi
}

# cut_id LINK — a short name for a library link, for Dojo's buttons
cut_id() { printf '%s' "$1" | sha1sum | cut -c1-12; }

# cut_suspects — looks again at the files that stopped early once; the ones that still do wait for you
cut_suspects() {
  local sus="$ROOT/.state/cutcheck.suspect" chk="$ROOT/.state/cutcheck.checked" rev="$ROOT/.state/cutcheck.review"
  local now first link f r tgt id
  [[ -s "$sus" ]] || return 0
  now=$(date +%s)
  local keep="" done_="" add=""
  while IFS=$'\t' read -r first link <&3; do
    [[ -n "$link" && -L "$link" ]] || continue
    f=$(cut_target "$link") || continue
    tgt=$(readlink "$link")
    if (( now - first < CUTCHECK_CONFIRM )); then keep+="$first"$'\t'"$link"$'\n'; continue; fi
    r=0; cut_probe "$f" || r=$?
    case $r in
      0) done_+="$now"$'\t'ok$'\t'"$link"$'\t'"$tgt"$'\n'; cut_say "${link##*/}: plays to the end now" ok ;;
      2) keep+="$first"$'\t'"$link"$'\n' ;;
      1)
        if [[ -n "${CUT_DRYRUN:-}" ]]; then cut_say "${link##*/}: stops early" warn; keep+="$first"$'\t'"$link"$'\n'; continue; fi
        id=$(cut_id "$link")
        grep -qs "^[0-9]*"$'\t'"$id"$'\t' "$rev" || add+="$now"$'\t'"$id"$'\t'"$link"$'\t'"$tgt"$'\n'
        done_+="$now"$'\t'review$'\t'"$link"$'\t'"$tgt"$'\n'
        cut_say "${link##*/}: stops early — read in full next" warn ;;
    esac
  done 3<"$sus"
  [[ -n "${CUT_DRYRUN:-}" ]] && return 0
  printf '%s' "$keep" >"$sus.tmp"; mv -f "$sus.tmp" "$sus"
  printf '%s' "$done_" >>"$chk"
  printf '%s' "$add" >>"$rev"
}

# cut_review_prune — files that wait for you, minus the ones gone or replaced meanwhile
cut_review_prune() {
  local rev="$ROOT/.state/cutcheck.review" at id link tgt keep=""
  [[ -s "$rev" ]] || return 0
  while IFS=$'\t' read -r at id link tgt; do
    [[ -L "$link" && "$(readlink "$link")" == "$tgt" ]] && keep+="$at"$'\t'"$id"$'\t'"$link"$'\t'"$tgt"$'\n'
  done <"$rev"
  printf '%s' "$keep" >"$rev.tmp"; mv -f "$rev.tmp" "$rev"
  local vf="$ROOT/.state/cutcheck.verify"
  [[ -f "$vf" ]] && awk -F'\t' 'FILENAME == ARGV[1] { w[$2] = 1; next } ($1 in w)' "$rev" "$vf" >"$vf.tmp" && mv -f "$vf.tmp" "$vf"
  return 0
}

# cut_review_take ID — prints "path<TAB>target" of a file that waits for you, and takes it off the list
cut_review_take() {
  local rev="$ROOT/.state/cutcheck.review" at id link tgt hit="" keep=""
  [[ "$1" =~ ^[0-9a-f]{12}$ && -s "$rev" ]] || return 1
  while IFS=$'\t' read -r at id link tgt; do
    if [[ "$id" == "$1" && -z "$hit" ]]; then hit="$link"$'\t'"$tgt"; else keep+="$at"$'\t'"$id"$'\t'"$link"$'\t'"$tgt"$'\n'; fi
  done <"$rev"
  [[ -n "$hit" ]] || return 1
  printf '%s' "$keep" >"$rev.tmp"; mv -f "$rev.tmp" "$rev"
  cut_verify_set "$1"
  printf '%s\n' "$hit"
}

# replace-file ID — Dojo's "Replace": blocklists the release of a file that waits for you, searches again
replace_file() {
  local hit link tgt out state title app now
  hit=$(cut_review_take "${1:-}") || die "that file isn't waiting for you any more — reload the page"
  IFS=$'\t' read -r link tgt <<<"$hit"
  if [[ ! -L "$link" || "$(readlink "$link")" != "$tgt" ]]; then ok "${link##*/} was replaced meanwhile — nothing to do"; return 0; fi
  out=$(cut_replace "$link") || { printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$(cut_id "$link")" "$link" "$tgt" >>"$ROOT/.state/cutcheck.review"; die "Sonarr or Radarr didn't answer — try again in a minute"; }
  IFS=$'\t' read -r state title app <<<"$out"
  now=$(date +%s)
  printf '%s\t%s\t%s\t%s\n' "$now" "$state" "$link" "$tgt" >>"$ROOT/.state/cutcheck.checked"
  case $state in
    replaced) cut_log "$app" replaced "$title" "${link##*/}"; ok "${title}: blocklisted, ${app^} searches for another release" ;;
    manual)   cut_log "$app" manual "$title" "${link##*/}"; warn "${title}: ${app^} doesn't know which download it came from — pick another release there with Interactive Search" ;;
    gone)     ok "${link##*/} isn't in ${app^} any more — nothing to do" ;;
  esac
}

# keep-file ID — Dojo's "Keep": the file stays and counts as fine (looked at again in 30 days)
keep_file() {
  local hit link tgt
  hit=$(cut_review_take "${1:-}") || die "that file isn't waiting for you any more — reload the page"
  IFS=$'\t' read -r link tgt <<<"$hit"
  printf '%s\tok\t%s\t%s\n' "$(date +%s)" "$link" "$tgt" >>"$ROOT/.state/cutcheck.checked"
  ok "${link##*/} stays"
}

# Full read: a file the quick read found stopping early twice is then read once from start to end
# through Emby's own ffmpeg (the same whole-file read a viewer's report gets, lib/reports.sh), in the
# background, one file at a time and only while nobody is watching (it pulls the whole file from
# usenet). ffmpeg complains where the video breaks, and AIOStreams logs any zeros it served on the
# way. Damage found: the release is replaced like one that broke while playing (its own daily
# limit; past it, the file waits for you and is tried again a day later). Nothing found: the file
# stays, like pressing Keep. A read that can't finish (Emby away, over 30 minutes) leaves the file
# for you, and is tried again a day later.
#
# .state/cutcheck.verify    id<TAB>reading|unclear|damaged<TAB>at<TAB>detail   (files in .review)
# .state/cutcheck.verified  at<TAB>fine|replaced|manual|damaged|unclear<TAB>file<TAB>seconds   (30 days, for Dojo)
CUTCHECK_FULLREAD_DAY=20   # whole files read a day at most

cut_verify_set() { # cut_verify_set ID [STATE [DETAIL]] — without STATE the line goes
  local f="$ROOT/.state/cutcheck.verify"
  { [[ ! -f "$f" ]] || awk -F'\t' -v id="$1" '$1 != id' "$f"
    [[ -z "${2:-}" ]] || printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$(date +%s)" "${3:-}"; } >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

cut_verified_log() { # cut_verified_log RESULT LINK SECONDS
  local f="$ROOT/.state/cutcheck.verified"
  { [[ ! -f "$f" ]] || awk -F'\t' -v c="$(( $(date +%s) - 30 * 86400 ))" '$1 >= c' "$f"
    printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$1" "/library/${2#"$NINJARR_DATA/library/"}" "${3:-0}"; } >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

# cut_verify_next — "id<TAB>link<TAB>target" of the oldest file waiting for you that hasn't been read
# in full yet (or whose read couldn't finish, or couldn't be acted on, a day ago or more)
cut_verify_next() {
  local rev="$ROOT/.state/cutcheck.review" vf="$ROOT/.state/cutcheck.verify"
  [[ -s "$rev" ]] || return 0
  touch "$vf"
  sort -n "$rev" | awk -F'\t' -v vf="$vf" -v old="$(( $(date +%s) - 86400 ))" '
    FILENAME == vf { if (!(($2 == "unclear" || $2 == "damaged") && $3 < old)) busy[$1] = 1; next }
    NF >= 4 && !($2 in busy) { print $2 "\t" $3 "\t" $4; exit }' "$vf" -
}

cut_fullreads_today() { awk -F'\t' -v c="$(( $(date +%s) - 86400 ))" '$1 >= c' "$ROOT/.state/cutcheck.verified" 2>/dev/null | wc -l; }

# cut_watching — 0 when Emby is playing something to someone now (failing to ask Emby counts as no)
cut_watching() {
  local s n
  s=$(report_emby "/Sessions?ActiveWithinSeconds=600" 2>/dev/null) || return 1
  n=$(jq '[.[]? | select(.NowPlayingItem != null)] | length' <<<"$s" 2>/dev/null) || return 1
  (( ${n:-0} > 0 ))
}

# cut_full_read LINK — "ok", "broken DETAIL" or nothing (couldn't finish): the whole file once, and
# what AIOStreams logged while serving it
cut_full_read() {
  local link=$1 tgt start fr lz
  tgt=$(cut_target "$link") || return 0
  start=$(date +%s)
  fr=$(report_full_read "/library/${link#"$NINJARR_DATA/library/"}") || fr=""
  if [[ $fr == ok ]]; then
    lz=$(report_log_zeros "$tgt" "$start")
    [[ -z "$lz" ]] || fr="broken zeros"
  fi
  printf '%s' "$fr"
}

# verify-files — the background run (ninjarr-fullread, started from the 5-minute pass): reads the
# files that wait for you in full, one after another, and settles each one it can
verify_files() {
  local vf="$ROOT/.state/cutcheck.verify" rev="$ROOT/.state/cutcheck.review"
  local next id link tgt start secs fr out state title app
  mkdir -p "$ROOT/.state"
  exec 7>"$ROOT/.state/cutcheck.verify.lock"
  flock -n 7 || return 0
  # holding the lock: a read still marked as running was cut off (a restart) and starts over
  [[ -f "$vf" ]] && { awk -F'\t' '$2 != "reading"' "$vf" >"$vf.tmp"; mv -f "$vf.tmp" "$vf"; }
  while next=$(cut_verify_next) && [[ -n "$next" ]]; do
    IFS=$'\t' read -r id link tgt <<<"$next"
    if [[ ! -L "$link" || "$(readlink "$link")" != "$tgt" ]]; then   # replaced or gone meanwhile
      cut_review_take "$id" >/dev/null || true; cut_verify_set "$id"; continue
    fi
    if (( $(cut_fullreads_today) >= CUTCHECK_FULLREAD_DAY )); then cut_say "$CUTCHECK_FULLREAD_DAY files read in full today — the rest wait for tomorrow" info; break; fi
    if cut_watching; then cut_say "someone is watching — the full read waits" info; break; fi
    cut_verify_set "$id" reading
    cut_say "${link##*/}: reading the whole file" info
    start=$(date +%s)
    fr=$(cut_full_read "$link")
    secs=$(( $(date +%s) - start ))
    # you pressed Replace or Keep meanwhile: that stands
    if ! awk -F'\t' -v id="$id" '$2 == id { f = 1 } END { exit !f }' "$rev" 2>/dev/null; then cut_verify_set "$id"; continue; fi
    case $fr in
      ok)
        cut_review_take "$id" >/dev/null || true
        printf '%s\tok\t%s\t%s\n' "$(date +%s)" "$link" "$tgt" >>"$ROOT/.state/cutcheck.checked"
        cut_verify_set "$id"; cut_verified_log fine "$link" "$secs"
        cut_say "${link##*/}: plays through — kept" ok ;;
      broken*)
        if (( $(cut_replaced_today fullread) >= CUTCHECK_MAX_DAY )); then
          cut_verify_set "$id" damaged "${fr#broken }"; cut_verified_log damaged "$link" "$secs"
          cut_say "${link##*/}: damaged, but today's replacements are used up — waits for you" warn; continue
        fi
        cut_review_take "$id" >/dev/null || true
        if ! out=$(cut_replace "$link"); then
          printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$id" "$link" "$tgt" >>"$rev"
          cut_verify_set "$id" damaged "${fr#broken }"; cut_verified_log damaged "$link" "$secs"; continue
        fi
        IFS=$'\t' read -r state title app <<<"$out"
        cut_verify_set "$id"
        case $state in
          replaced|manual)
            cut_log "$app" "$state" "$title" "${link##*/}" fullread
            printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$state" "$link" "$tgt" >>"$ROOT/.state/cutcheck.checked"
            cut_verified_log "$state" "$link" "$secs"
            cut_say "${link##*/}: damaged — $state" warn ;;
        esac ;;
      *)
        cut_verify_set "$id" unclear; cut_verified_log unclear "$link" "$secs"
        cut_say "${link##*/}: the full read couldn't finish — waits for you" warn ;;
    esac
  done
}

# cut_verify_start — starts the background run when a file waits to be read in full
cut_verify_start() {
  [[ -z "${CUT_DRYRUN:-}" && -n "$(cut_verify_next)" ]] || return 0
  command -v systemd-run >/dev/null && [[ -d /run/systemd/system ]] || return 0
  systemctl is-active --quiet ninjarr-fullread 2>/dev/null && return 0
  systemd-run --quiet --collect --unit=ninjarr-fullread "$ROOT/bootstrap.sh" verify-files >/dev/null 2>&1 || true
}

# cut_since NOW — looks older than this count as not looked at: 30 days, or since the last
# "Check whole library" (lib/libcheck.sh), whichever is later
cut_since() {
  local c=$(( $1 - ${CUTCHECK_SKIP:-$CUTCHECK_AGAIN} )) asked
  asked=$(cat "$ROOT/.state/libcheck.asked" 2>/dev/null || echo 0)
  [[ "$asked" =~ ^[0-9]+$ ]] && (( asked > c && asked <= $1 )) && c=$asked
  printf '%s' "$c"
}

# cut_scan — looks at library files not looked at for 30 days, newest first
cut_scan() {
  local chk="$ROOT/.state/cutcheck.checked" sus="$ROOT/.state/cutcheck.suspect" now start link f r
  local probed=0 cuts=0 new_sus="" new_chk="" rel=""
  local -A releases=()
  now=$(date +%s); start=$SECONDS
  touch "$chk" "$sus"
  while IFS=$'\t' read -r link tgt <&3; do
    (( probed < CUTCHECK_PER_RUN && SECONDS - start < CUTCHECK_SECONDS )) || break
    is_video "${link##*/}" || continue
    f=$(cut_target "$link") || continue
    probed=$((probed + 1))
    r=0; cut_probe "$f" || r=$?
    case $r in
      0) new_chk+="$now"$'\t'ok$'\t'"$link"$'\t'"$tgt"$'\n' ;;
      1) cuts=$((cuts + 1)); rel=${f#*/by-id/}; releases[${rel%%/*}]=1; new_sus+="$now"$'\t'"$link"$'\n'; cut_say "${link##*/}: stops early" warn ;;
      2) new_chk+="$now"$'\t'unreadable$'\t'"$link"$'\t'"$tgt"$'\n' ;;   # again in a day
    esac
  done 3< <(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l -printf '%T@\t%p\t%l\n' 2>/dev/null \
             | sort -rn | cut -f2- \
             | awk -F'\t' -v c="$(cut_since "$now")" -v d="$((now - ${CUTCHECK_SKIP:-86400}))" -v ck="$chk" -v sk="$sus" '
                 FILENAME == ck { if (($2 != "unreadable" && $1 >= c) || ($2 == "unreadable" && $1 >= d)) seen[$3 "\t" $4] = 1; next }
                 FILENAME == sk { sus[$2] = 1; next }
                 !($0 in seen) && !($1 in sus)' "$chk" "$sus" -)
  # many releases at once is AIOStreams having trouble, not that many damaged ones: nothing is kept
  # (a season pack is one release, however many of its episodes stop early)
  local brake=0
  if (( ${#releases[@]} >= 5 && cuts * 2 >= probed )); then
    cut_say "$cuts of $probed files stop early — that looks like AIOStreams trouble, so nothing is replaced" warn
    brake=1
  fi
  [[ -n "${CUT_DRYRUN:-}" ]] && return 0
  if (( ! brake )); then
    printf '%s' "$new_sus" >>"$sus"
    # only the newest look per file, none older than 30 days
    { cat "$chk"; printf '%s' "$new_chk"; } \
      | awk -F'\t' -v c="$((now - CUTCHECK_AGAIN))" '$1 >= c && NF >= 4 { last[$3 "\t" $4] = $1 "\t" $2 } END { for (p in last) print last[p] "\t" p }' >"$chk.tmp"
    mv -f "$chk.tmp" "$chk"
    cut_days "$probed" "$cuts"
  fi
  cut_summary "$probed" "$cuts" "$((SECONDS - start))" "$brake"
}

# cut_days CHECKED CUT — adds a pass to today's numbers, keeps 30 days
cut_days() {
  local f="$ROOT/.state/cutcheck.days"
  (( $1 > 0 )) || return 0
  { [[ ! -f "$f" ]] || cat "$f"; printf '%s\t%s\t%s\n' "$(date +%F)" "$1" "$2"; } \
    | awk -F'\t' -v c="$(date -d '30 days ago' +%F)" '$1 >= c { n[$1] += $2; s[$1] += $3 } END { for (d in n) print d "\t" n[d] "\t" s[d] }' \
    | sort >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

# cut_summary PROBED CUT SECONDS BRAKE — the numbers Dojo shows
cut_summary() {
  local f="$ROOT/.state/cutcheck.json" chk="$ROOT/.state/cutcheck.checked" sus="$ROOT/.state/cutcheck.suspect"
  local now total ok bad waiting review brake_at=0
  now=$(date +%s)
  total=$(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l 2>/dev/null \
            | grep -Eic '\.(mkv|mp4|m4v|avi|ts|m2ts|wmv|mov)$' || true)
  # looked at and fine, as each link points now (since the last "Check whole library", if that's later)
  ok=$(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l -printf '%p\t%l\n' 2>/dev/null \
         | awk -F'\t' -v ck="$chk" -v c="$(CUTCHECK_SKIP="" cut_since "$now")" 'FILENAME == ck { if ($2 != "unreadable" && $2 != "review" && $1 >= c) good[$3 "\t" $4] = 1; else if ($2 == "review") delete good[$3 "\t" $4]; next } ($0 in good)' "$chk" - | wc -l)
  bad=$(awk -F'\t' -v d="$((now - 86400))" '$2 == "unreadable" && $1 >= d' "$chk" 2>/dev/null | wc -l)
  waiting=$(grep -c . "$sus" 2>/dev/null || true)
  review=$(grep -c . "$ROOT/.state/cutcheck.review" 2>/dev/null || true)
  brake_at=$(jq -r '.brake_at // 0' "$f" 2>/dev/null || echo 0)
  (( $4 )) && brake_at=$now
  jq -n --argjson at "$now" --argjson total "${total:-0}" --argjson ok "${ok:-0}" --argjson bad "${bad:-0}" \
        --argjson waiting "${waiting:-0}" --argjson review "${review:-0}" --argjson probed "$1" --argjson cut "$2" --argjson secs "$3" \
        --argjson brake_at "${brake_at:-0}" --argjson per_run "$CUTCHECK_PASS" --argjson max_day "$CUTCHECK_MAX_DAY" \
    '{at: $at, library: $total, checked: $ok, unreadable: $bad, waiting: $waiting, review: $review,
      pass: {files: $probed, stopped: $cut, seconds: $secs}, brake_at: $brake_at, per_run: $per_run, max_day: $max_day}' >"$f.tmp" \
    && mv -f "$f.tmp" "$f"
}

# cut_zeros FILE OFFSET [BYTES] — 0 when the BYTES (4096) at OFFSET are all zeros (2: couldn't read them)
cut_zeros() {
  local n z len=${3:-4096}
  n=$(timeout 60 dd if="$1" iflag=skip_bytes,count_bytes skip="$2" count="$len" bs=4096 status=none 2>/dev/null | wc -c) || return 2
  (( n == len )) || return 2
  z=$(timeout 60 dd if="$1" iflag=skip_bytes,count_bytes skip="$2" count="$len" bs=4096 status=none 2>/dev/null | tr -d '\0' | wc -c)
  (( z == 0 ))
}

# cut_log_holes — "SIZE OFFSET" for each hole of zeros AIOStreams served since the last read. The
# zeros are where the log says "bad element id at M" (it shows them, 16 | 48 bytes); from "serves
# damage as it is from N" on, AIOStreams serves the broken bytes as they are, which aren't zeros
# (Angry Birds: 4 KB at M almost all zeros, at N almost none). OFFSET is M: the 48 bytes there are
# read again before anything is replaced.
cut_log_holes() {
  local at="$ROOT/.state/cutcheck.logat" since now
  now=$(date +%s)
  since=$(cat "$at" 2>/dev/null || echo $(( now - 600 )))
  [[ "$since" =~ ^[0-9]+$ ]] && (( since <= now && now - since < 86400 )) || since=$(( now - 600 ))
  command -v docker >/dev/null || return 0
  docker logs aiostreams --since "$since" --until "$now" 2>&1 \
    | grep -oE 'serves damage as it is from [0-9]+: tracker lost the structure; tracker: bad element id at [0-9]+ under \[[0-9]+\.\.Some\([0-9]+\)[^]]*\]: 0{32} \| 0{32}' \
    | sed -E 's/.*bad element id at ([0-9]+) under \[[0-9]+\.\.Some\(([0-9]+)\).*/\2 \1/' \
    | sort -u
  [[ -n "${CUT_DRYRUN:-}" ]] || printf '%s' "$now" >"$at"
}

# cut_holes — new holes from the log become suspects; ones that are still there 10 minutes later
# are replaced (the same daily limit as files that stop early)
cut_holes() {
  local f="$ROOT/.state/cutcheck.holes" now size off link tgt first out state title app keep="" r
  local -A bysize=() known=()
  now=$(date +%s); touch "$f"
  while IFS=$'\t' read -r first link off; do [[ -n "$link" ]] && known[$link]=1; done <"$f"
  local holes; holes=$(cut_log_holes) || holes=""
  if [[ -n "$holes" ]]; then
    # library files by size (only looked up when there's a hole to place)
    while IFS=$'\t' read -r link; do
      tgt=$(cut_target "$link") || continue
      size=$(stat -Lc %s "$tgt" 2>/dev/null) || continue
      bysize[$size]+="$link"$'\n'
    done < <(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l 2>/dev/null)
    # the log gives the MKV's own end, which is the reported size unless AIOStreams reports it
    # bigger (packs): then match by the end in each file's header (only read when needed)
    local need=0 h e
    while read -r size off; do [[ -n "${bysize[$size]:-}" ]] || need=1; done <<<"$holes"
    if (( need )); then
      while IFS= read -r link; do
        tgt=$(cut_target "$link") || continue
        is_video "${link##*/}" || continue
        e=$(cut_mkv_end "$tgt"); [[ -n "$e" ]] || continue
        h=$(stat -Lc %s "$tgt" 2>/dev/null) || continue
        (( e != h )) && bysize[$e]+="$link"$'\n'
      done < <(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l 2>/dev/null)
    fi
    while read -r size off; do
      [[ -n "${bysize[$size]:-}" ]] || continue
      while IFS= read -r link; do
        [[ -n "$link" && -z "${known[$link]:-}" ]] || continue
        tgt=$(cut_target "$link") || continue
        cut_zeros "$tgt" "$off" 48 || continue
        known[$link]=1
        printf '%s\t%s\t%s\n' "$now" "$link" "$off" >>"$f"
        cut_say "${link##*/}: broke while playing (zeros at $off)" warn
      done <<<"${bysize[$size]}"
    done <<<"$holes"
  fi
  # the second look
  while IFS=$'\t' read -r first link off <&3; do
    [[ -n "$link" && -L "$link" ]] || continue
    if (( now - first < CUTCHECK_CONFIRM )); then keep+="$first"$'\t'"$link"$'\t'"$off"$'\n'; continue; fi
    (( now - first < 7 * 86400 )) || continue
    tgt=$(cut_target "$link") || continue
    r=0; cut_zeros "$tgt" "$off" 48 || r=$?
    case $r in
      1) cut_say "${link##*/}: plays past the bad spot now" ok; continue ;;
      2) keep+="$first"$'\t'"$link"$'\t'"$off"$'\n'; continue ;;
    esac
    if [[ -n "${CUT_DRYRUN:-}" ]]; then cut_say "${link##*/}: broke while playing — would be replaced" warn; keep+="$first"$'\t'"$link"$'\t'"$off"$'\n'; continue; fi
    if (( $(cut_replaced_today playback) >= CUTCHECK_MAX_DAY )); then keep+="$first"$'\t'"$link"$'\t'"$off"$'\n'; continue; fi
    out=$(cut_replace "$link") || { keep+="$first"$'\t'"$link"$'\t'"$off"$'\n'; continue; }
    IFS=$'\t' read -r state title app <<<"$out"
    case $state in
      replaced|manual) cut_log "$app" "$state" "$title" "${link##*/}" playback ;;
    esac
  done 3<"$f"
  [[ -n "${CUT_DRYRUN:-}" ]] && return 0
  printf '%s' "$keep" >"$f.tmp"; mv -f "$f.tmp" "$f"
}

# Damage that isn't zeros: a release whose pieces don't fit together (The Rings of Power S03E01: every
# 200 MB a join about 300 KB off). AIOStreams logs "serves damage as it is from N: tracker lost the
# structure" and serves the bytes as they are, so no read finds zeros, but the player stalls there and
# Emby starts again at the same spot every 15 seconds, and each try logs the same line. The same N
# for the same file 3 times or more within 10 minutes while someone plays it is damage for sure, and
# the release is replaced right away (the same daily limit), if Emby also started that file 3 times or
# more in those minutes (its ffmpeg logs): a single break line is often harmless (the bytes play), and
# a viewer seeking around doesn't hit the same spot each time. The very end of a file is left out:
# players read it to find their way, and a break there doesn't stop playback.
CUTCHECK_BREAK_REPEATS=3
CUTCHECK_BREAK_WINDOW=600

# cut_log_breaks SINCE [UNTIL] — "EPOCH<TAB>SIZE<TAB>OFFSET" for each "lost the structure" line
cut_log_breaks() {
  command -v docker >/dev/null || return 0
  docker logs aiostreams --since "$1" ${2:+--until "$2"} 2>&1 | grep -F 'tracker lost the structure' \
    | jq -Rr 'fromjson? | select(.msg? // "" | test("serves damage as it is from [0-9]+: tracker lost the structure"))
        | [(.time | sub("\\.[0-9]+Z$"; "Z") | fromdate),
           (.msg | capture("Some\\((?<s>[0-9]+)\\)").s),
           (.msg | capture("as it is from (?<n>[0-9]+)").n)] | @tsv' 2>/dev/null
}

# cut_repeated_breaks — stdin: cut_log_breaks lines; stdout: "SIZE OFFSET" that broke often enough
cut_repeated_breaks() {
  sort -t$'\t' -k2,2 -k3,3n -k1,1n | awk -F'\t' -v need="$CUTCHECK_BREAK_REPEATS" -v win="$CUTCHECK_BREAK_WINDOW" '
    $3 + 1048576 >= $2 { next }                         # the last MB: players look there
    { k = $2 " " $3
      if (k != last) { n = 0; last = k }
      t[++n] = $1                                       # sorted: the times of this break, oldest first
      if (n >= need && t[n] - t[n - need + 1] <= win && !(k in done)) { print k; done[k] = 1 } }'
}

# cut_links_of_size SIZE — library links whose file has that size; failing that, whose MKV ends
# there (AIOStreams can report a pack's file bigger than its video)
cut_links_of_size() {
  local link tgt found=""
  while IFS= read -r link; do
    tgt=$(cut_target "$link") || continue
    [[ "$(stat -Lc %s "$tgt" 2>/dev/null)" == "$1" ]] && found+="$link"$'\n'
  done < <(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l 2>/dev/null)
  if [[ -z "$found" ]]; then
    while IFS= read -r link; do
      is_video "${link##*/}" || continue
      tgt=$(cut_target "$link") || continue
      [[ "$(cut_mkv_end "$tgt")" == "$1" ]] && found+="$link"$'\n'
    done < <(find "$NINJARR_DATA/library/tv" "$NINJARR_DATA/library/movies" -type l 2>/dev/null)
  fi
  printf '%s' "$found"
}

# cut_emby_restarts LINK — how many of Emby's ffmpeg logs for this file changed in the last 15 minutes
cut_emby_restarts() {
  local dir="$NINJARR_DATA/appdata/emby/logs" path="/library/${1#"$NINJARR_DATA"/library/}"
  find "$dir" -maxdepth 1 -name 'ffmpeg-*.txt' -mmin -15 -print0 2>/dev/null | xargs -0 -r grep -lsF -- "$path" 2>/dev/null | wc -l
}

# cut_breaks — the 5-minute pass: new lines from AIOStreams' log, kept 15 minutes, and a release
# replaced once the same break repeated (.state/cutcheck.breaks: epoch<TAB>size<TAB>offset)
cut_breaks() {
  local f="$ROOT/.state/cutcheck.breaks" at="$ROOT/.state/cutcheck.breakat" now since size off link out state title app
  now=$(date +%s); touch "$f"
  since=$(cat "$at" 2>/dev/null || echo $(( now - 600 )))
  [[ "$since" =~ ^[0-9]+$ ]] && (( since <= now && now - since < 86400 )) || since=$(( now - 600 ))
  { awk -F'\t' -v old=$(( now - 900 )) '$1 >= old' "$f"; cut_log_breaks "$since" "$now"; } | sort -u >"$f.tmp"
  [[ -n "${CUT_DRYRUN:-}" ]] || { mv -f "$f.tmp" "$f"; printf '%s' "$now" >"$at"; }
  local acted
  while read -r size off; do
    [[ -n "$off" ]] || continue
    acted=0
    while IFS= read -r link; do
      [[ -n "$link" ]] || continue
      (( $(cut_emby_restarts "$link") >= CUTCHECK_BREAK_REPEATS )) || { cut_say "${link##*/}: broke at $off, but Emby didn't keep restarting it" info; continue; }
      if [[ -n "${CUT_DRYRUN:-}" ]]; then cut_say "${link##*/}: broke $CUTCHECK_BREAK_REPEATS times at $off while playing — would be replaced" warn; continue; fi
      (( $(cut_replaced_today playback) < CUTCHECK_MAX_DAY )) || { cut_say "daily limit reached; ${link##*/} waits" warn; continue; }
      out=$(cut_replace "$link") || continue
      acted=1
      IFS=$'\t' read -r state title app <<<"$out"
      case $state in
        replaced|manual) cut_log "$app" "$state" "$title" "${link##*/}" playback ;;
      esac
      cut_say "${link##*/}: broke again and again at $off while playing — replaced" warn
    done < <(cut_links_of_size "$size")
    # done with this break: its lines go, so it isn't counted again (kept while it may still repeat)
    (( acted )) && [[ -z "${CUT_DRYRUN:-}" ]] && { awk -F'\t' -v s="$size" -v o="$off" '!($2 == s && $3 == o)' "$f" >"$f.tmp" && mv -f "$f.tmp" "$f"; }
  done < <(cut_repeated_breaks <"${CUT_DRYRUN:+$f.tmp}${CUT_DRYRUN:-$f}")
  rm -f "$f.tmp"
}

# cutcheck — the 5-minute pass from host-status
cutcheck() {
  [[ -n "${NINJARR_DATA:-}" && -d "$NINJARR_DATA/library" ]] || return 0
  [[ -n "${SONARR_API_KEY:-}${RADARR_API_KEY:-}" ]] || return 0
  [[ -d "$NINJARR_DATA/stream/aiostreams/usenet" ]] || return 0     # AIOStreams' library isn't mounted
  mkdir -p "$ROOT/.state"
  cut_review_prune || true
  cut_suspects || true
  cut_holes || true
  cut_breaks || true
  cut_scan || true
  cut_verify_start || true
}

# check-files [--list] — every library file at once, also ones looked at lately; the ones that stop
# early wait for you in Dojo (--list: only say which, change nothing)
check_files() {
  [[ -d "$NINJARR_DATA/stream/aiostreams/usenet" ]] || die "AIOStreams' library isn't mounted — is AIOStreams running?"
  mkdir -p "$ROOT/.state"
  [[ "${1:-}" == --list ]] && CUT_DRYRUN=1
  info "reading 1 MB at the start, middle and end of every library file — this takes a while"
  CUT_SAY=1 CUTCHECK_PER_RUN=1000000 CUTCHECK_SECONDS=1000000 CUTCHECK_SKIP=0 cut_scan
  if [[ -n "${CUT_DRYRUN:-}" ]]; then ok "done — nothing was changed"; return 0; fi
  CUT_SAY=1 CUTCHECK_CONFIRM=0 cut_suspects
  ok "done — files that stop early are read in full next, in the background (Dojo → Stats → Files)"
}

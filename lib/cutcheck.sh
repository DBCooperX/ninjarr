# shellcheck shell=bash
# ninjarr — damaged copies: files that break while someone plays them.
#
# Most damage on usenet is parts that are gone; AIOStreams finds those itself (its full check, see
# lib/libcheck.sh) and has Sonarr/Radarr fetch another copy. What's left is a release with every part
# there that still breaks while it plays: a part that holds zeros, or pieces that don't fit together.
# AIOStreams logs it when it serves such a spot, with the file's size (not its name). ninjarr reads
# that log every 5 minutes (from host-status) and puts each file that broke on a list. A log line
# alone isn't proof (a fetch that failed once looks the same, and AIOStreams' own engine had a fault
# that made good releases break: fixed in 2.3.0, see lib/enginefix.sh), so every file on the list is
# then read once from start to end through Emby's own ffmpeg, in the background, one file at a time
# and only while nobody watches. Only a file that breaks there too is replaced on its own: its
# release is marked failed in Sonarr/Radarr (which blocklists it), the file leaves the library and
# another release is searched for. At most 10 a day, and never while AUTO_REPLACE='no' or while
# AIOStreams runs an engine ninjarr knows is faulty: then the file waits for you in Dojo, with
# Replace and Keep. Replace (job replace-file) does the same by hand; Keep (job keep-file) leaves it.
#
# .state/cutcheck.review   at<TAB>id<TAB>path<TAB>target<TAB>why   (files that broke while playing:
#                          read in full next; the ones that can't be settled wait for you. why:
#                          zeros | breaks; id = sha1(path)[:12] for Dojo's buttons)
# .state/cutcheck.verify   id<TAB>reading|unclear|damaged<TAB>at<TAB>detail   (the full read of each)
# .state/cutcheck.verified at<TAB>fine|replaced|manual|damaged|unclear<TAB>file<TAB>seconds   (30 days, for Dojo)
# .state/cutcheck.checked  at<TAB>ok|replaced|manual<TAB>path<TAB>target   (settled files, 30 days)
# .state/cutcheck.failed   app grabId at   (grabs marked failed, so a season pack is marked once; 90 days)
# .state/cutcheck.tsv      at<TAB>app<TAB>replaced|manual<TAB>title<TAB>file<TAB>playback|report|you   (for Dojo, 30 days;
#                          older rows also say fullread, or nothing: ninjarr's quick read, removed in 2.4.0)
# .state/cutcheck.paused   why nothing is replaced on its own now: off | engine (no file: it is)
# .state/cutcheck.logat    up to when AIOStreams' log was read for zeros
# .state/cutcheck.breaks   epoch<TAB>size<TAB>offset   (AIOStreams' "lost the structure" lines, 15 minutes)

CUTCHECK_MAX_DAY=10        # releases replaced on their own a day at most (a season pack is one)
CUTCHECK_FULLREAD_DAY=20   # whole files read a day at most

cut_say() { [[ -n "${CUT_SAY:-}" ]] && "${2:-info}" "$1" >&2; return 0; }

# cut_target LINK — the host path a library link plays from (only links into AIOStreams' library)
cut_target() {
  local t; t=$(readlink "$1") || return 1
  [[ "$t" == /mnt/aiostreams/* ]] || return 1
  printf '%s' "$NINJARR_DATA/stream/${t#/mnt/}"
}

# cut_mkv_end FILE — where an MKV's video really ends, from its header (the Segment's size); empty
# when it isn't an MKV or the size is open. AIOStreams can report a file bigger than that (a
# season pack: 160 MB more on a 5.3 GB episode), and its log gives the header's end.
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

# cut_log APP replaced|manual TITLE FILE [playback|report|you] — how it was found
cut_log() {
  local f="$ROOT/.state/cutcheck.tsv" cut
  cut=$(date -d '30 days ago' +%s)
  { [[ ! -f "$f" ]] || awk -F'\t' -v c="$cut" '$1 >= c' "$f"
    printf '%s\t%s\t%s\t%s\t%s%s\n' "$(date +%s)" "$1" "$2" "${3//$'\t'/ }" "${4//$'\t'/ }" "${5:+$'\t'$5}"; } >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

# cut_replaced_today — releases ninjarr replaced on its own in 24 h (a viewer's or your Replace doesn't count)
cut_replaced_today() {
  awk -F'\t' -v c="$(( $(date +%s) - 86400 ))" '$1 >= c && $3 == "replaced" && ($6 == "playback" || $6 == "fullread") && !seen[$4]++' \
    "$ROOT/.state/cutcheck.tsv" 2>/dev/null | wc -l
}

# cut_paused — why nothing is replaced on its own now (prints off or engine), fails when it is.
# engine: AIOStreams' engine has the fault that breaks good releases at every join (lib/enginefix.sh
# found it in this AIOStreams version), yet AIOStreams runs without ninjarr's fixed image
# (ENGINE_FIX='no', or the build failed): a file that breaks then isn't the release's fault.
cut_paused() {
  local line img run
  [[ "${AUTO_REPLACE:-yes}" == no ]] && { printf 'off'; return 0; }
  [[ -s "$ROOT/.state/enginefix" ]] && read -r line <"$ROOT/.state/enginefix" || return 1
  [[ "$line" == "$(enginefix_tag) "*" fix" ]] || return 1
  command -v docker >/dev/null || return 1
  run=$(docker inspect -f '{{.Config.Image}}' aiostreams 2>/dev/null) || return 1
  img=$(enginefix_image)
  [[ "$run" == "$img" ]] && return 1
  printf 'engine'
}

# cut_replace LINK [nosearch] — prints "replaced|manual|gone<TAB>title<TAB>app"; fails when the app can't be asked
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
  # a season pack: its first damaged episode marks the grab failed, the others follow it
  local failed="$ROOT/.state/cutcheck.failed"
  if ! awk -v k="$app $gid" '($1 " " $2) == k { f = 1 } END { exit !f }' "$failed" 2>/dev/null; then
    api POST "$BASE/history/failed/$gid" >/dev/null || { printf 'manual\t%s\t%s\n' "$title" "$app"; return 0; }
    printf '%s %s %s\n' "$app" "$gid" "$(date +%s)" >>"$failed"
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

# cut_queue LINK WHY — a file that broke while playing goes on the list, to be read in full
cut_queue() {
  local rev="$ROOT/.state/cutcheck.review" id tgt
  id=$(cut_id "$1"); tgt=$(readlink "$1") || return 0
  awk -F'\t' -v id="$id" '$2 == id { f = 1 } END { exit !f }' "$rev" 2>/dev/null && return 0
  [[ -n "${CUT_DRYRUN:-}" ]] && { cut_say "${1##*/}: broke while playing ($2) — would be read in full" warn; return 0; }
  printf '%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$id" "$1" "$tgt" "$2" >>"$rev"
  cut_say "${1##*/}: broke while playing ($2) — read in full next" warn
}

# cut_review_prune — the list, minus the files gone or replaced meanwhile
cut_review_prune() {
  local rev="$ROOT/.state/cutcheck.review" at id link tgt why keep=""
  [[ -s "$rev" ]] || return 0
  while IFS=$'\t' read -r at id link tgt why; do
    [[ -L "$link" && "$(readlink "$link")" == "$tgt" ]] && keep+="$at"$'\t'"$id"$'\t'"$link"$'\t'"$tgt"$'\t'"$why"$'\n'
  done <"$rev"
  printf '%s' "$keep" >"$rev.tmp"; mv -f "$rev.tmp" "$rev"
  local vf="$ROOT/.state/cutcheck.verify"
  [[ -f "$vf" ]] && awk -F'\t' 'FILENAME == ARGV[1] { w[$2] = 1; next } ($1 in w)' "$rev" "$vf" >"$vf.tmp" && mv -f "$vf.tmp" "$vf"
  return 0
}

# cut_review_take ID — prints "path<TAB>target<TAB>why" of a file on the list, and takes it off
cut_review_take() {
  local rev="$ROOT/.state/cutcheck.review" at id link tgt why hit="" keep=""
  [[ "$1" =~ ^[0-9a-f]{12}$ && -s "$rev" ]] || return 1
  while IFS=$'\t' read -r at id link tgt why; do
    if [[ "$id" == "$1" && -z "$hit" ]]; then hit="$link"$'\t'"$tgt"$'\t'"$why"
    else keep+="$at"$'\t'"$id"$'\t'"$link"$'\t'"$tgt"$'\t'"$why"$'\n'; fi
  done <"$rev"
  [[ -n "$hit" ]] || return 1
  printf '%s' "$keep" >"$rev.tmp"; mv -f "$rev.tmp" "$rev"
  cut_verify_set "$1"
  printf '%s\n' "$hit"
}

cut_checked() { printf '%s\t%s\t%s\t%s\n' "$(date +%s)" "$1" "$2" "$3" >>"$ROOT/.state/cutcheck.checked"; }

# replace-file ID — Dojo's "Replace": blocklists the release of a file on the list, searches again
replace_file() {
  local hit link tgt why out state title app
  hit=$(cut_review_take "${1:-}") || die "that file isn't waiting for you any more — reload the page"
  IFS=$'\t' read -r link tgt why <<<"$hit"
  if [[ ! -L "$link" || "$(readlink "$link")" != "$tgt" ]]; then ok "${link##*/} was replaced meanwhile — nothing to do"; return 0; fi
  out=$(cut_replace "$link") || { printf '%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$(cut_id "$link")" "$link" "$tgt" "$why" >>"$ROOT/.state/cutcheck.review"; die "Sonarr or Radarr didn't answer — try again in a minute"; }
  IFS=$'\t' read -r state title app <<<"$out"
  cut_checked "$state" "$link" "$tgt"
  case $state in
    replaced) cut_log "$app" replaced "$title" "${link##*/}" you; ok "${title}: blocklisted, ${app^} searches for another release" ;;
    manual)   cut_log "$app" manual "$title" "${link##*/}" you; warn "${title}: ${app^} doesn't know which download it came from — pick another release there with Interactive Search" ;;
    gone)     ok "${link##*/} isn't in ${app^} any more — nothing to do" ;;
  esac
}

# keep-file ID — Dojo's "Keep": the file stays
keep_file() {
  local hit link tgt
  hit=$(cut_review_take "${1:-}") || die "that file isn't waiting for you any more — reload the page"
  IFS=$'\t' read -r link tgt _ <<<"$hit"
  cut_checked ok "$link" "$tgt"
  ok "${link##*/} stays"
}

# Full read: a file on the list is read once from start to end through Emby's own ffmpeg (the same
# whole-file read a viewer's report gets, lib/reports.sh), in the background, one file at a time and
# only while nobody is watching (it pulls the whole file from usenet). ffmpeg complains where the
# video breaks, and AIOStreams logs any zeros it served on the way. Damage found: the release is
# replaced (unless paused or past the daily limit: then it waits for you, read again a day later).
# Nothing found: the file stays (a fetch that failed once). A read that can't finish (Emby away,
# over 30 minutes) leaves the file for you, and is tried again a day later.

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

# cut_verify_next — "id<TAB>link<TAB>target" of the oldest file on the list that hasn't been read in
# full yet (or whose read couldn't finish, or couldn't be acted on, a day ago or more)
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
# files on the list in full, one after another, and settles each one it can
verify_files() {
  local vf="$ROOT/.state/cutcheck.verify" rev="$ROOT/.state/cutcheck.review"
  local next id link tgt start secs fr out state title app paused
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
        cut_checked ok "$link" "$tgt"
        cut_verify_set "$id"; cut_verified_log fine "$link" "$secs"
        cut_say "${link##*/}: plays through — kept" ok ;;
      broken*)
        paused=$(cut_paused) || paused=""
        if [[ -n "$paused" ]] || (( $(cut_replaced_today) >= CUTCHECK_MAX_DAY )); then
          cut_verify_set "$id" damaged "${fr#broken }"; cut_verified_log damaged "$link" "$secs"
          cut_say "${link##*/}: damaged, but ${paused:+automatic replacing is $paused — }it waits for you" warn; continue
        fi
        cut_review_take "$id" >/dev/null || true
        if ! out=$(cut_replace "$link"); then
          printf '%s\t%s\t%s\t%s\t%s\n' "$(date +%s)" "$id" "$link" "$tgt" "${fr#broken }" >>"$rev"
          cut_verify_set "$id" damaged "${fr#broken }"; cut_verified_log damaged "$link" "$secs"; continue
        fi
        IFS=$'\t' read -r state title app <<<"$out"
        cut_verify_set "$id"
        case $state in
          replaced|manual)
            cut_log "$app" "$state" "$title" "${link##*/}" playback
            cut_checked "$state" "$link" "$tgt"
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

# Zeros while playing: AIOStreams logs "hole fill serves damage as it is from N … bad element id at
# M … 000…" when it serves zeros, with the file's size. The 48 bytes at M are read again: still
# zeros, the file goes on the list.
# cut_zeros FILE OFFSET [BYTES] — 0 when the BYTES (4096) at OFFSET are all zeros (2: couldn't read them)
cut_zeros() {
  local n z len=${3:-4096}
  n=$(timeout 60 dd if="$1" iflag=skip_bytes,count_bytes skip="$2" count="$len" bs=4096 status=none 2>/dev/null | wc -c) || return 2
  (( n == len )) || return 2
  z=$(timeout 60 dd if="$1" iflag=skip_bytes,count_bytes skip="$2" count="$len" bs=4096 status=none 2>/dev/null | tr -d '\0' | wc -c)
  (( z == 0 ))
}

# cut_log_holes — "SIZE OFFSET" for each hole of zeros AIOStreams served since the last read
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

# cut_holes — files where AIOStreams served zeros, still zeros there now, go on the list
cut_holes() {
  local holes size off link tgt
  holes=$(cut_log_holes) || holes=""
  [[ -n "$holes" ]] || return 0
  while read -r size off; do
    [[ -n "$off" ]] || continue
    while IFS= read -r link; do
      [[ -n "$link" ]] || continue
      tgt=$(cut_target "$link") || continue
      cut_zeros "$tgt" "$off" 48 || continue
      cut_queue "$link" zeros
    done < <(cut_links_of_size "$size")
  done <<<"$holes"
}

# Breaks that aren't zeros: pieces that don't fit together. AIOStreams logs "serves damage as it is
# from N: tracker lost the structure" and serves the bytes as they are; the player stalls there and
# Emby starts again at the same spot every 15 seconds, each try logging the same line. The same N for
# the same file 3 times or more within 10 minutes, while Emby started that file 3 times or more (its
# ffmpeg logs), puts it on the list: a single break line is often harmless, and a viewer seeking
# around doesn't hit the same spot each time. The very end of a file is left out: players read it to
# find their way, and a break there doesn't stop playback.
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

# cut_breaks — the 5-minute pass: new lines from AIOStreams' log, kept 15 minutes; a file whose break
# repeated goes on the list (.state/cutcheck.breaks: epoch<TAB>size<TAB>offset)
cut_breaks() {
  local f="$ROOT/.state/cutcheck.breaks" at="$ROOT/.state/cutcheck.breakat" now since size off link queued
  now=$(date +%s); touch "$f"
  since=$(cat "$at" 2>/dev/null || echo $(( now - 600 )))
  [[ "$since" =~ ^[0-9]+$ ]] && (( since <= now && now - since < 86400 )) || since=$(( now - 600 ))
  { awk -F'\t' -v old=$(( now - 900 )) '$1 >= old' "$f"; cut_log_breaks "$since" "$now"; } | sort -u >"$f.tmp"
  [[ -n "${CUT_DRYRUN:-}" ]] || { mv -f "$f.tmp" "$f"; printf '%s' "$now" >"$at"; }
  while read -r size off; do
    [[ -n "$off" ]] || continue
    queued=0
    while IFS= read -r link; do
      [[ -n "$link" ]] || continue
      (( $(cut_emby_restarts "$link") >= CUTCHECK_BREAK_REPEATS )) || { cut_say "${link##*/}: broke at $off, but Emby didn't keep restarting it" info; continue; }
      cut_queue "$link" breaks; queued=1
    done < <(cut_links_of_size "$size")
    # done with this break: its lines go, so it isn't counted again (kept while it may still repeat)
    (( queued )) && [[ -z "${CUT_DRYRUN:-}" ]] && { awk -F'\t' -v s="$size" -v o="$off" '!($2 == s && $3 == o)' "$f" >"$f.tmp" && mv -f "$f.tmp" "$f"; }
  done < <(cut_repeated_breaks <"${CUT_DRYRUN:+$f.tmp}${CUT_DRYRUN:-$f}")
  rm -f "$f.tmp"
}

# cut_upgrade — once, from 2.4.0 on: the quick read's state goes (its suspects and its list). A file
# it listed that the full read found damaged stays on the list.
cut_upgrade() {
  local s="$ROOT/.state" vf="$ROOT/.state/cutcheck.verify" rev="$ROOT/.state/cutcheck.review"
  [[ -f "$s/cutcheck.v2" ]] && return 0
  rm -f "$s/cutcheck.suspect" "$s/cutcheck.days" "$s/cutcheck.json" "$s/cutcheck.holes"
  if [[ -s "$rev" ]]; then
    touch "$vf"
    awk -F'\t' -v OFS='\t' 'FILENAME == ARGV[1] { if ($2 == "damaged") d[$1] = 1; next }
      NF == 4 && ($2 in d) { print $0, "fullread" } NF >= 5' "$vf" "$rev" >"$rev.tmp" && mv -f "$rev.tmp" "$rev"
  fi
  : >"$s/cutcheck.v2"
}

# cut_housekeeping — settled files and marked grabs don't pile up forever
cut_housekeeping() {
  local now f; now=$(date +%s)
  f="$ROOT/.state/cutcheck.checked"
  [[ -f "$f" ]] && awk -F'\t' -v c=$(( now - 30 * 86400 )) '$1 >= c' "$f" >"$f.tmp" && mv -f "$f.tmp" "$f"
  f="$ROOT/.state/cutcheck.failed"
  [[ -f "$f" ]] && awk -v c=$(( now - 90 * 86400 )) -v now="$now" 'NF == 2 { print $0, now; next } $3 >= c' "$f" >"$f.tmp" && mv -f "$f.tmp" "$f"
  return 0
}

# cutcheck — the 5-minute pass from host-status
cutcheck() {
  [[ -n "${NINJARR_DATA:-}" && -d "$NINJARR_DATA/library" ]] || return 0
  [[ -n "${SONARR_API_KEY:-}${RADARR_API_KEY:-}" ]] || return 0
  [[ -d "$NINJARR_DATA/stream/aiostreams/usenet" ]] || return 0     # AIOStreams' library isn't mounted
  mkdir -p "$ROOT/.state"
  cut_upgrade || true
  cut_housekeeping || true
  cut_review_prune || true
  cut_holes || true
  cut_breaks || true
  local p; if p=$(cut_paused); then printf '%s\n' "$p" >"$ROOT/.state/cutcheck.paused"; else rm -f "$ROOT/.state/cutcheck.paused"; fi
  cut_verify_start || true
}

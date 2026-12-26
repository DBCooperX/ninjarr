# shellcheck shell=bash
# ninjarr — problem reports from the people who watch (the "Report a problem" page, dojo/report.py).
#
# Someone signs in there with their Emby login, picks what they watched and says what went wrong:
# it stops or hangs, it's in the wrong language, or it's the wrong movie or episode. The page can't
# do anything itself: it drops the report into .state/reports/queue/<id>, a systemd path unit
# notices and runs `bootstrap.sh run-reports`, and the host looks into it with the same checks
# ninjarr uses on its own (lib/cutcheck.sh):
#
#   stops or hangs   AIOStreams' log for zeros it served in that file (or the same break again and
#                    again), a read around the spot where they stopped (Emby keeps the position); if
#                    all of that looks fine, the whole file once
#                    through Emby's ffmpeg (a few minutes); and Emby's own log of that play
#   wrong language   the file's audio tracks against ninjarr's preferred language
#   wrong title      the file's length against Sonarr/Radarr's; always waits for you in Dojo
#
# The answer goes to .state/reports/out/<id>.json, which the page shows. A damaged file or a missing
# language comes with a Replace button, and every other answer with "Replace anyway" (the checks can
# miss damage): the release is blocklisted in Sonarr/Radarr and another one is searched for
# (cut_replace). For an episode they choose: only it, its whole season, or the whole series. Reports
# have no limits: someone who reports a problem has watched it. Dojo lists every report (Dojo → Library).
#
# .state/reports/queue/<id>   {"action":"check","id":…,"user":…,"item":…,"kind":"stops|language|wrong","note":…}
#                             {"action":"replace","id":…,"user":…,"scope":"episode|season|series"}
#                             (written by the page; read once, then removed)
# .state/reports/out/<id>.json  the report and its answer (30 days)
# .state/reports/details/<id>.txt  every app's logs on that title (lib/debug.sh), for Dojo's
#                             "Copy details"; not in the page's container (30 days)

REPORTS_DIR="$ROOT/.state/reports"
REPORT_REPLACING_STALE=1800   # seconds before a replace that never finished counts as failed
REPORT_KEEP_DAYS=30
REPORT_FULL_READ_SECONDS=1800

# report_full_read EMBYPATH [STOP] — the whole file once through Emby's own ffmpeg (copying, not
# converting: as fast as AIOStreams serves it), which complains where the video's structure breaks.
# Prints "ok", "broken N" (error lines; "File ended prematurely" counts as many) or nothing when there's
# no telling: it couldn't start (Emby or AIOStreams away), was cut off, or took longer than
# REPORT_FULL_READ_SECONDS. Only a read that got to the end makes a file "ok". STOP is a command asked
# every REPORT_STOP_EVERY seconds: once it says yes, the read ends and the function returns 2.
REPORT_STOP_EVERY=20
report_full_read() {
  local out rc=0 n log pid t=0 stopped=0 path=$1 stop=${2:-} mark="ninjarr-read-$$-$RANDOM"
  command -v docker >/dev/null || return 1
  log=$(mktemp) || return 1
  # Ending "docker exec" from here would leave ffmpeg reading on inside the container. So the time limit
  # runs in there, and its process id waits in the container's /tmp for report_read_end.
  # Emby's ffmpeg runs only through its own loader and libraries (the launcher next to it expects
  # another install folder; the binary alone says "no such file")
  # shellcheck disable=SC2016  # the container's shell fills these in
  ( set -o pipefail
    docker exec emby sh -c 'm=/tmp/$1; s=$2; shift 2; timeout "$s" "$@" & echo $! >"$m"; wait $!; rc=$?; rm -f "$m"; exit $rc' \
      sh "$mark" "$REPORT_FULL_READ_SECONDS" /app/emby/lib/ld-linux-x86-64.so.2 --library-path /app/emby/lib \
      /app/emby/bin/ffmpeg -nostdin -hide_banner -v error -i "$path" -map 0 -c copy -f null - 2>&1 | head -n 500 >"$log" ) >/dev/null 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1; t=$(( t + 1 ))
    if [[ -n "$stop" ]] && (( t % REPORT_STOP_EVERY == 0 )) && "$stop"; then stopped=1; break; fi
  done
  report_read_end "$mark"         # stopped, or more errors than anyone needs: nothing reads on in there
  wait "$pid" || rc=$?
  out=$(cat "$log"); rm -f "$log"
  (( stopped )) && return 2
  (( rc == 124 )) && return 1                                  # took too long: no verdict
  # the file couldn't even be opened: that's the way to it (AIOStreams, the mount), not the video
  grep -qiE 'opening input.*(input/output error|no such file|permission denied|not connected|stale file|timed out)' <<<"$out" && return 1
  n=$(grep -cvE '^[[:space:]]*$|Last message repeated' <<<"$out")
  grep -qi 'ended prematurely' <<<"$out" && n=$(( n + 10 ))
  if (( n >= 3 )); then printf 'broken %s' "$n"
  elif (( rc == 0 )); then printf 'ok'
  else return 1; fi                                            # stopped before the end: no verdict
}
report_read_end() { # report_read_end MARK — ends that read inside the container; nothing to do when it's over
  # shellcheck disable=SC2016
  docker exec emby sh -c '[ -f "/tmp/$1" ] || exit 0; kill "$(cat "/tmp/$1")"; rm -f "/tmp/$1"' sh "$1" >/dev/null 2>&1 || true
}

# ISO 639 codes Emby gives an audio track, by the language names ninjarr's settings use
report_lang_codes() {
  case "$1" in
    German) echo "ger deu de" ;; French) echo "fre fra fr" ;; Spanish) echo "spa es" ;; Italian) echo "ita it" ;;
    Dutch) echo "dut nld nl" ;; Portuguese) echo "por pt" ;; Polish) echo "pol pl" ;; Swedish) echo "swe sv" ;;
    Danish) echo "dan da" ;; Norwegian) echo "nor nob nno no nb" ;; Finnish) echo "fin fi" ;; Czech) echo "cze ces cs" ;;
    Hungarian) echo "hun hu" ;; Turkish) echo "tur tr" ;; Russian) echo "rus ru" ;; Japanese) echo "jpn ja" ;;
    Korean) echo "kor ko" ;; Chinese) echo "chi zho zh" ;; Greek) echo "gre ell el" ;; English) echo "eng en" ;;
    *) echo "" ;;
  esac
}

report_emby() { # report_emby PATH — GET from Emby with ninjarr's key
  [[ -n "${EMBY_API_KEY:-}" ]] || return 1
  http GET "${EMBY:-http://localhost:8096/emby}$1" "" -H "X-Emby-Token: $EMBY_API_KEY"
}

# report_write ID JSON — the answer for the page (and Dojo), written whole
report_write() {
  local f="$REPORTS_DIR/out/$1.json"
  printf '%s\n' "$2" >"$f.tmp" && mv -f "$f.tmp" "$f"
}

# report_window LINK OFFSET — reads 1 MB at a time from 4 MB before OFFSET to 4 MB after it.
# Prints "zeros MB" (a solid block of zeros there), "ends MB" (nothing more to read there, before
# the file's end) or "ok"; fails when AIOStreams doesn't answer at all.
report_window() {
  local f=$1 off=$2 size e start mb n buf got=0
  size=$(stat -Lc %s "$f" 2>/dev/null) || return 1
  e=$(cut_mkv_end "$f"); [[ "$e" =~ ^[0-9]+$ ]] && (( e > 8388608 && e < size )) && size=$e
  start=$(( off / 1048576 - 4 )); (( start < 0 )) && start=0
  buf=$(mktemp) || return 1
  for (( mb = start; mb <= start + 8 && mb * 1048576 < size; mb++ )); do
    if ! timeout 60 dd if="$f" of="$buf" bs=1M skip="$mb" count=1 status=none 2>/dev/null; then continue; fi
    n=$(stat -c %s "$buf"); got=1
    if (( n == 0 && (mb + 1) * 1048576 < size )); then rm -f "$buf"; printf 'ends %s' "$mb"; return 0; fi
    if (( n >= 262144 )) && cut_zero_run "$buf"; then rm -f "$buf"; printf 'zeros %s' "$mb"; return 0; fi
  done
  rm -f "$buf"
  (( got )) || return 1
  printf 'ok'
}

# report_log_zeros LINK SINCE — offsets AIOStreams logged serving zeros in this file since SINCE
# (epoch), that still read as zeros (cut_log_holes' pattern, matched by the file's size or MKV end)
report_log_zeros() {
  local tgt=$1 since=$2 size e off out=""
  command -v docker >/dev/null || return 0
  size=$(stat -Lc %s "$tgt" 2>/dev/null) || return 0
  e=$(cut_mkv_end "$tgt")
  while read -r s off; do
    [[ -n "$off" ]] || continue
    [[ "$s" == "$size" || "$s" == "$e" ]] || continue
    cut_zeros "$tgt" "$off" 48 && out+="$off "
  done < <(docker logs aiostreams --since "$since" 2>&1 \
    | grep -oE 'serves damage as it is from [0-9]+: tracker lost the structure; tracker: bad element id at [0-9]+ under \[[0-9]+\.\.Some\([0-9]+\)[^]]*\]: 0{32} \| 0{32}' \
    | sed -E 's/.*bad element id at ([0-9]+) under \[[0-9]+\.\.Some\(([0-9]+)\).*/\2 \1/' | sort -u)
  printf '%s' "${out% }"
}

# report_emby_log EMBYPATH — what Emby's own logs of playing this file (3 days) say:
# "converted" / "repackaged" (how it played) and "ended" (ffmpeg: the file ended prematurely or
# held broken data), space-separated
report_emby_log() {
  local dir="$NINJARR_DATA/appdata/emby/logs" f out=""
  [[ -d "$dir" ]] || return 0
  while IFS= read -r f; do
    case ${f##*/} in
      ffmpeg-transcode-*) [[ " $out " == *" converted "* ]] || out+=" converted" ;;
      ffmpeg-remux-*|ffmpeg-directstream-*) [[ " $out " == *" repackaged "* ]] || out+=" repackaged" ;;
    esac
    if grep -qsE 'File ended prematurely|Invalid data found when processing input|Truncating packet' "$f"; then
      [[ " $out " == *" ended "* ]] || out+=" ended"
    fi
  done < <(find "$dir" -maxdepth 1 -name 'ffmpeg-*.txt' -mtime -3 -print0 2>/dev/null | xargs -0 -r grep -lsF -- "$1" 2>/dev/null)
  printf '%s' "${out# }"
}

# report_arr_minutes EMBYPATH — how long Sonarr/Radarr say this episode or movie runs (minutes)
report_arr_minutes() {
  local p=$1
  case $p in
    /library/tv/*)
      arr_use sonarr; [[ -n "${API_KEY:-}" ]] || return 0
      arr_series_of "$p" runtime ;;
    /library/movies/*)
      arr_use radarr; [[ -n "${API_KEY:-}" ]] || return 0
      api GET "$BASE/movie" | jq -r --arg p "$p" 'first(.[] | select(.movieFile.path? == $p) | .runtime) // empty' ;;
  esac
}

# report_check JSON — looks into a new report and writes its answer
report_check() {
  local req=$1 id uid item kind note now user item_json name title path link tgt=""
  id=$(jq -r .id <<<"$req"); uid=$(jq -r .user <<<"$req"); item=$(jq -r .item <<<"$req")
  kind=$(jq -r .kind <<<"$req"); note=$(jq -r '.note // ""' <<<"$req" | tr -d '\000-\037' | cut -c1-300)
  [[ "$item" =~ ^[0-9a-f]{1,32}$ && "$kind" =~ ^(stops|language|wrong)$ ]] || return 1
  [[ -e "$REPORTS_DIR/out/$id.json" ]] && return 1          # an id is used once
  now=$(date +%s)
  # who and what, from Emby itself (the page's word isn't taken for either)
  user=$(report_emby "/Users/$uid") || return 1
  name=$(jq -r '.Name // empty' <<<"$user"); [[ -n "$name" ]] || return 1
  local base; base=$(jq -n --arg id "$id" --arg u "$uid" --arg n "$name" --arg i "$item" --arg k "$kind" --arg note "$note" --argjson at "$now" \
    '{id: $id, user: $u, name: $n, item: $i, kind: $k, note: $note, at: $at, status: "checking", findings: []}')
  item_json=$(report_emby "/Users/$uid/Items/$item?Fields=Path,MediaSources,MediaStreams,ProductionYear") \
    || { report_write "$id" "$(jq '.status = "done" | .verdict = "unknown" | .title = "–" | .findings = [{code: "no_item"}]' <<<"$base")"; return 0; }
  title=$(jq -r 'if .Type == "Episode" then "\(.SeriesName) S\(.ParentIndexNumber // 0 | tostring | if length < 2 then "0" + . else . end)E\(.IndexNumber // 0 | tostring | if length < 2 then "0" + . else . end) · \(.Name)"
                 else "\(.Name)\(if .ProductionYear then " (\(.ProductionYear))" else "" end)" end' <<<"$item_json")
  path=$(jq -r '(.MediaSources[0].Path // .Path) // empty' <<<"$item_json")
  base=$(jq --arg t "$title" --arg p "$path" --argjson it "$item_json" '.title = $t | .file = ($p | split("/") | last)
    | .type = ($it.Type // "") | .season = (if $it.Type == "Episode" then ($it.ParentIndexNumber // null) else null end)
    | .series = (if $it.Type == "Episode" then ($it.SeriesName // "") else null end)' <<<"$base")
  report_write "$id" "$base"                                   # the page shows "looking into it"
  if [[ "$path" != /library/* || "$path" == *..* ]]; then
    report_write "$id" "$(jq '.status = "done" | .verdict = "unknown" | .findings = [{code: "not_library"}]' <<<"$base")"; return 0
  fi
  link="$NINJARR_DATA$path"
  tgt=$(cut_target "$link" 2>/dev/null) || tgt=""
  local target_now=""; [[ -L "$link" ]] && target_now=$(readlink "$link")
  base=$(jq --arg l "$target_now" '.link = $l' <<<"$base")
  local findings='[]' verdict=fine
  add() { findings=$(jq -c --arg c "$1" --arg d "${2:-}" '. + [{code: $c, detail: $d}]' <<<"$findings"); }

  case $kind in
    stops)
      if [[ -z "$tgt" || ! -e "$tgt" ]]; then
        add not_stream; verdict=unknown
      else
        local runtime pos size off w lz el played since
        runtime=$(jq -r '(.MediaSources[0].RunTimeTicks // .RunTimeTicks // 0) / 10000000 | floor' <<<"$item_json")
        pos=$(jq -r '(.UserData.PlaybackPositionTicks // 0) / 10000000 | floor' <<<"$item_json")
        played=$(jq -r '.UserData.LastPlayedDate // empty' <<<"$item_json")
        size=$(stat -Lc %s "$tgt" 2>/dev/null || echo 0)
        # 1 · what AIOStreams logged while serving it (from an hour before their last play, at most 3 days)
        since=$(date -d "${played:-@0}" +%s 2>/dev/null || echo 0); since=$(( since - 3600 ))
        (( since < now - 3 * 86400 )) && since=$(( now - 3 * 86400 ))
        lz=$(report_log_zeros "$tgt" "$since")
        if [[ -n "$lz" ]]; then
          off=${lz%% *}
          add log_zeros "$(( runtime > 0 && size > 0 ? off * runtime / size / 60 : 0 ))"; verdict=damaged
        fi
        # … or the same break again and again, where the bytes aren't zeros (lib/cutcheck.sh cut_breaks)
        if [[ $verdict != damaged ]]; then
          local e br; e=$(cut_mkv_end "$tgt")
          br=$(cut_log_breaks "$since" | awk -F'\t' -v s="$size" -v e="${e:-x}" '$2 == s || $2 == e' | cut_repeated_breaks | head -n 1)
          if [[ -n "$br" ]]; then
            off=${br##* }
            add log_breaks "$(( runtime > 0 && size > 0 ? off * runtime / size / 60 : 0 ))"; verdict=damaged
          fi
        fi
        # 2 · around the spot where they stopped
        if (( pos > 0 && runtime > 0 && size > 0 )); then
          off=$(( size * pos / runtime ))
          if w=$(report_window "$tgt" "$off"); then
            case $w in
              zeros*) add zeros_at_stop "$(( pos / 60 ))"; verdict=damaged ;;
              ends*)  add ends_at_stop "$(( pos / 60 ))"; verdict=damaged ;;
              ok)     add fine_at_stop "$(( pos / 60 ))" ;;
            esac
          else
            add cant_read; [[ $verdict == damaged ]] || verdict=unknown
          fi
        fi
        # 3 · nothing found so far: the whole file once (the page says it takes a few minutes)
        if [[ $verdict == fine ]]; then
          report_write "$id" "$(jq --argjson f "$findings" '.findings = ($f + [{code: "full_read_running", detail: ""}])' <<<"$base")"
          local fr fstart; fstart=$(date +%s)
          if fr=$(report_full_read "$path") && [[ -n "$fr" ]]; then
            if [[ $fr == broken* ]]; then add full_read_broken "${fr#broken }"; verdict=damaged
            else
              # reading it all also makes AIOStreams log any zeros it served
              lz=$(report_log_zeros "$tgt" "$fstart")
              if [[ -n "$lz" ]]; then add full_read_broken zeros; verdict=damaged; else add full_read_ok; fi
            fi
          else
            add full_read_failed; verdict=unknown
          fi
        fi
        # 4 · Emby's log of the play: how it played, and whether ffmpeg ran out of video
        el=$(report_emby_log "$path")
        [[ " $el " == *" converted "* ]] && add converted
        [[ " $el " == *" repackaged "* && " $el " != *" converted "* ]] && add repackaged
        if [[ " $el " == *" ended "* ]]; then
          add ffmpeg_ended
          # on its own it isn't proof (a player that gives up can cut ffmpeg off), but with a read
          # that couldn't get through it is
          [[ $verdict == unknown && "$findings" == *cant_read* ]] && verdict=damaged
        fi
        (( pos > 0 )) || add no_position
      fi ;;
    language)
      local want codes have
      want=${PREFERRED_LANGUAGE:-German}
      if [[ "${want,,}" == none ]]; then add no_language_set; verdict=unknown
      else
        codes=" $(report_lang_codes "$want") ${want,,} "
        have=$(jq -r '[.MediaStreams[]? | select(.Type == "Audio") | {l: ((.Language // "") | ascii_downcase), d: (.IsDefault // false), t: (.DisplayTitle // "")}]' <<<"$item_json")
        local hit def tracks
        hit=$(jq -r --arg c "$codes" '[.[] | select(.l as $l | $l != "" and ($c | contains(" " + $l + " ")))] | length' <<<"$have")
        def=$(jq -r --arg c "$codes" '[.[] | select(.l as $l | .d and $l != "" and ($c | contains(" " + $l + " ")))] | length' <<<"$have")
        tracks=$(jq -r '[.[] | .t] | join(", ")' <<<"$have")
        if (( hit == 0 )); then
          add audio_missing "$tracks"; verdict=language_missing
          # replacing only helps if there is a copy with it: ask Sonarr/Radarr what the indexers have
          local found
          if found=$(report_lang_find "$link" episode) && [[ "$found" =~ ^[0-9]+$ ]]; then
            if (( found > 0 )); then add lang_release_found "$found"; else add lang_release_none; verdict=language_none; fi
          fi
        elif (( def == 0 )); then add audio_not_default "$tracks"; verdict=language_ok
        else add audio_present "$tracks"; verdict=language_ok; fi
        findings=$(jq -c --arg w "$want" '. + [{code: "wanted", detail: $w}]' <<<"$findings")
      fi ;;
    wrong)
      local fmin amin
      fmin=$(jq -r '(.MediaSources[0].RunTimeTicks // .RunTimeTicks // 0) / 600000000 | floor' <<<"$item_json")
      amin=$(report_arr_minutes "$path" 2>/dev/null || true)
      if [[ "$amin" =~ ^[0-9]+$ ]] && (( amin > 0 && fmin > 0 )); then
        if (( fmin * 100 < amin * 75 || fmin * 100 > amin * 135 )); then add length_off "$fmin/$amin"; else add length_ok "$fmin/$amin"; fi
      fi
      verdict=ask_admin ;;
  esac
  local status="done"; [[ $verdict == ask_admin ]] && status=waiting
  report_write "$id" "$(jq --arg v "$verdict" --arg s "$status" --argjson f "$findings" --argjson t "$(date +%s)" \
    '.verdict = $v | .status = $s | .findings = $f | .checked_at = $t | .replaceable = ($v == "damaged" or $v == "language_missing")' <<<"$base")"
}

# report_lang_find LINK SCOPE — how many releases Sonarr/Radarr can find right now with the preferred
# language (the indexers are asked, like an interactive search; up to a few minutes). Releases the
# app turns down (blocklisted, not allowed by the profile, …) don't count. An episode looks for that
# episode; a season or the whole series for the reported episode's season (packs included).
# Prints the count; fails when the app can't be asked.
report_lang_find() {
  local link=$1 scope=${2:-episode} want=${PREFERRED_LANGUAGE:-German} p q sid files fid sn eps ep rel
  p="/library/${link#"$NINJARR_DATA/library/"}"
  case $p in
    /library/tv/*)
      arr_use sonarr; [[ -n "${API_KEY:-}" ]] || return 1
      sid=$(arr_series_of "$p") || return 1
      [[ -n "$sid" ]] || return 1
      files=$(api GET "$BASE/episodefile?seriesId=$sid") || return 1
      fid=$(jq -r --arg p "$p" 'first(.[] | select(.path == $p) | .id) // empty' <<<"$files")
      sn=$(jq -r --arg p "$p" 'first(.[] | select(.path == $p) | .seasonNumber) // empty' <<<"$files")
      [[ -n "$fid" && -n "$sn" ]] || return 1
      if [[ $scope == episode ]]; then
        eps=$(api GET "$BASE/episode?seriesId=$sid") || return 1
        ep=$(jq -r --argjson f "$fid" 'first(.[] | select(.episodeFileId == $f) | .id) // empty' <<<"$eps")
        [[ -n "$ep" ]] || return 1
        q="episodeId=$ep"
      else
        q="seriesId=$sid&seasonNumber=$sn"
      fi ;;
    /library/movies/*)
      arr_use radarr; [[ -n "${API_KEY:-}" ]] || return 1
      ep=$(api GET "$BASE/movie" | jq -r --arg p "$p" 'first(.[] | select(.movieFile.path? == $p) | .id) // empty') || return 1
      [[ -n "$ep" ]] || return 1
      q="movieId=$ep" ;;
    *) return 1 ;;
  esac
  rel=$(API_TIMEOUT=300 api GET "$BASE/release?$q") || return 1
  jq -r --arg w "${want,,}" '[.[] | select((.rejected // false) | not)
    | select(((.languages // []) | any((.name // "") | ascii_downcase == $w))
          or ((.customFormats // []) | any((.name // "") | ascii_downcase == $w + " audio")))] | length' <<<"$rel"
}

# report_replace ID [ADMIN] [SCOPE] — blocklists the release behind a report and searches for another.
# SCOPE: episode (default), season or series — every episode file of that season or series goes,
# each release blocklisted once, and one search follows (lib/cutcheck.sh cut_replace_scope). The
# person who reported it may replace it whatever the check found (they watched it: "replace
# anyway"); a wrong title that waits for you can be replaced from Dojo too (ADMIN=1).
report_replace() {
  local id=$1 admin=${2:-0} scope=${3:-episode} f r link now out state title app l
  local nr=0 nm=0 first="" firsta=""
  [[ $scope =~ ^(episode|season|series)$ ]] || scope=episode
  f="$REPORTS_DIR/out/$id.json"
  r=$(cat "$f" 2>/dev/null) || return 1
  now=$(date +%s)
  # a replace that was cut off (the host went down mid-way) may be pressed again after 30 minutes
  if [[ "$(jq -r .status <<<"$r")" == replacing ]]; then
    (( now - $(jq -r '.replacing_at // 0' <<<"$r") > REPORT_REPLACING_STALE )) || return 0
    r=$(jq '.status = "failed"' <<<"$r")
  fi
  [[ "$(jq -r .status <<<"$r")" =~ ^(done|waiting|failed|no_language)$ ]] || return 0
  echo "report $id: replace $scope$( (( admin == 1 )) && echo " (from Dojo)")"
  # the page shows "Replacing it…" from now on, not the Replace button again
  r=$(jq --argjson t "$now" --arg sc "$scope" '.status = "replacing" | .replacing_at = $t | .scope = $sc' <<<"$r")
  report_write "$id" "$r"
  # the library link this report is about: the one Emby named, if it still points where it did
  link=$(report_link "$r") || { report_write "$id" "$(jq --argjson t "$now" '.status = "gone" | .replaced_at = $t' <<<"$r")"; return 0; }
  # wrong language: only replace when there is a copy with it to take its place
  local want=${PREFERRED_LANGUAGE:-German} found
  if [[ "$(jq -r .kind <<<"$r")" == language && "${want,,}" != none ]]; then
    found=$(report_lang_find "$link" "$scope") && [[ "$found" =~ ^[0-9]+$ ]] \
      || { echo "report $id: Sonarr/Radarr couldn't be asked for releases"; report_write "$id" "$(jq '.status = "failed"' <<<"$r")"; return 1; }
    echo "report $id: $found release(s) with ${PREFERRED_LANGUAGE:-German}"
    if (( found == 0 )); then
      report_write "$id" "$(jq --argjson t "$now" --arg sc "$scope" '.status = "no_language" | .checked_at = $t | .scope = $sc' <<<"$r")"
      return 0
    fi
  fi
  out=$(cut_replace_scope "$link" "$scope") || { report_write "$id" "$(jq '.status = "failed"' <<<"$r")"; return 1; }
  while IFS=$'\t' read -r state title app l; do
    case $state in
      replaced|manual)
        cut_log "$app" "$state" "$title" "${l##*/}" report
        printf '%s\t%s\t%s\t%s\n' "$now" "$state" "$l" "$(readlink "$l" 2>/dev/null)" >>"$ROOT/.state/cutcheck.checked"
        if [[ $state == replaced ]]; then nr=$(( nr + 1 )); else nm=$(( nm + 1 )); fi
        [[ -n "$first" ]] || { first=$state; firsta=$app; } ;;
    esac
  done <<<"$out"
  if (( nr > 0 )); then state=replaced; elif (( nm > 0 )); then state=manual; else state=gone; fi
  echo "report $id: $scope → $nr replaced, $nm for you"
  report_write "$id" "$(jq --arg s "$state" --argjson t "$now" --arg a "${firsta:-sonarr}" --argjson adm "$admin" \
    --arg sc "$scope" --argjson nr "$nr" --argjson nm "$nm" \
    '.status = $s | .replaced_at = $t | .app = $a | .by_admin = ($adm == 1) | .scope = $sc | .replaced_n = $nr | .manual_n = $nm' <<<"$r")"
}

# report_link REPORT — the library link of a report's file, if it still points where it did then
report_link() {
  local r=$1 item uid path link
  item=$(jq -r .item <<<"$r"); uid=$(jq -r .user <<<"$r")
  path=$(report_emby "/Users/$uid/Items/$item?Fields=Path,MediaSources" | jq -r '(.MediaSources[0].Path // .Path) // empty') || return 1
  [[ "$path" == /library/* && "$path" != *..* ]] || return 1
  link="$NINJARR_DATA$path"
  [[ -L "$link" && "$(readlink "$link")" == "$(jq -r '.link // ""' <<<"$r")" ]] || return 1
  printf '%s' "$link"
}

# run-reports — started by ninjarr-reports.path when the page hands something in
run_reports() {
  local q id raw action
  mkdir -p "$REPORTS_DIR/queue" "$REPORTS_DIR/out"
  exec 8>"$REPORTS_DIR/.lock"
  flock -n 8 || return 0
  while :; do
    q=$(find "$REPORTS_DIR/queue" -maxdepth 1 -mindepth 1 -not -type d -not -name '.*' -printf '%T@ %p\n' 2>/dev/null | sort -n | head -n 1 | cut -d' ' -f2-)
    [[ -n "$q" ]] || break
    # out of the page's reach first, and never through a link it planted
    mv -f "$q" "$REPORTS_DIR/.taking" 2>/dev/null || continue
    if [[ -L "$REPORTS_DIR/.taking" || ! -f "$REPORTS_DIR/.taking" ]]; then rm -f "$REPORTS_DIR/.taking"; continue; fi
    raw=$(head -c 4096 "$REPORTS_DIR/.taking"); rm -f "$REPORTS_DIR/.taking"
    jq -e 'type == "object"' >/dev/null 2>&1 <<<"$raw" || continue
    id=$(jq -r '.id // ""' <<<"$raw"); action=$(jq -r '.action // ""' <<<"$raw")
    [[ "$id" =~ ^[0-9a-f]{16}$ && "$(jq -r '.user // ""' <<<"$raw")" =~ ^[0-9a-f]{32}$ ]] || continue
    case $action in
      check) report_check "$raw" || true; debug_for_report "$id" || true ;;   # details for you (lib/debug.sh)
      replace)
        # only the person who reported it
        [[ "$(jq -r .user "$REPORTS_DIR/out/$id.json" 2>/dev/null)" == "$(jq -r .user <<<"$raw")" ]] || continue
        # … while Emby still knows them and they aren't disabled there
        if ! report_emby "/Users/$(jq -r .user <<<"$raw")" | jq -e '.Policy.IsDisabled != true' >/dev/null 2>&1; then
          echo "report $id: replace refused (the Emby user is gone or disabled)"; continue
        fi
        report_replace "$id" 0 "$(jq -r '.scope // "episode"' <<<"$raw")" || true ;;
    esac
  done
  # answers older than 30 days go
  find "$REPORTS_DIR/out" -maxdepth 1 -name '*.json' -mtime +"$REPORT_KEEP_DAYS" -delete 2>/dev/null || true
  find "$REPORTS_DIR/details" -maxdepth 1 -name '*.txt' -mtime +"$REPORT_KEEP_DAYS" -delete 2>/dev/null || true
}

# report-replace|report-dismiss ID — Dojo's buttons for a report that waits for you
report_admin() {
  local cmd=$1 id=${2:-} f r
  [[ "$id" =~ ^[0-9a-f]{16}$ ]] || die "not a report: $id"
  f="$REPORTS_DIR/out/$id.json"
  r=$(cat "$f" 2>/dev/null) || die "that report is gone — reload the page"
  case $cmd in
    report-dismiss)
      report_write "$id" "$(jq --argjson t "$(date +%s)" '.status = "dismissed" | .dismissed_at = $t' <<<"$r")"
      ok "$(jq -r .title <<<"$r"): left as it is" ;;
    report-replace)
      report_replace "$id" 1 || die "Sonarr or Radarr didn't answer — try again in a minute"
      r=$(cat "$f")
      case $(jq -r .status <<<"$r") in
        replaced) ok "$(jq -r .title <<<"$r"): blocklisted, $(jq -r '.app | ascii_upcase[0:1] + .[1:]' <<<"$r" 2>/dev/null || echo Sonarr/Radarr) searches for another release" ;;
        manual)   warn "$(jq -r .title <<<"$r"): it doesn't know which download it came from — pick another release there with Interactive Search" ;;
        gone)     ok "$(jq -r .title <<<"$r") was replaced or removed meanwhile — nothing to do" ;;
        *)        die "couldn't replace it — see $LOG" ;;
      esac ;;
  esac
}

# The systemd units that look into a report as soon as the page hands it in
install_reports_runner() {
  mkdir -p "$REPORTS_DIR/queue" "$REPORTS_DIR/out" "$REPORTS_DIR/page"
  chmod 700 "$REPORTS_DIR"
  command -v systemctl >/dev/null && [[ -d /run/systemd/system ]] || return 0
  cat >/etc/systemd/system/ninjarr-reports.service <<EOF
[Unit]
Description=ninjarr: look into problem reports
After=docker.service

[Service]
Type=oneshot
ExecStart=$ROOT/bootstrap.sh run-reports
EOF
  cat >/etc/systemd/system/ninjarr-reports.path <<EOF
[Unit]
Description=ninjarr: watch for problem reports

[Path]
PathExistsGlob=$REPORTS_DIR/queue/*
Unit=ninjarr-reports.service

[Install]
WantedBy=multi-user.target
EOF
  if ! { systemctl daemon-reload && systemctl enable --now ninjarr-reports.path >/dev/null 2>&1; }; then
    warn "could not start the problem report runner (ninjarr-reports.path)"
  fi
}

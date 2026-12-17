# shellcheck shell=bash
# ninjarr — Emby sessions left "playing" after the player went away.
#
# A player that goes quiet without saying it stopped (a phone locked mid-episode, a browser tab left
# in the background) is normally ended by Emby once the conversion it was fed sits unused. When
# nothing was converting anymore (the conversion had already reached the end, or the file played as
# is), Emby has nothing to time out: the session stays on Emby's dashboard as playing, its clock
# running on to the end, until that player comes back or Emby restarts. Emby has no call to end
# another device's session, so every 5 minutes (from host-status) ninjarr reports "stopped" for a
# session that has been quiet for SESSIONS_QUIET_MIN minutes, the way that player would have: with
# the sign-in and play session Emby logged for that device, at the position Emby already has saved
# for that viewer, so nothing is marked watched and the resume point stays where it was.
#
# A player can also stay on the last second of an episode with nobody there (a TV app on its end
# screen): it keeps telling Emby it plays, so the session never goes quiet, and a "stopped" from
# anyone else is undone by its next check-in. Such a player is still connected, so it gets Emby's own
# remote Stop (what Stop on Emby's dashboard sends), once it has stood within SESSIONS_END_SEC of the
# end, not moving, for SESSIONS_QUIET_MIN minutes. A paused player that still checks in is never
# touched, wherever it is; one that has been silent for SESSIONS_PAUSED_MIN minutes (a TV switched off
# while paused) is reported stopped like any other quiet player.
#
# .state/sessions.tsv   at<TAB>user<TAB>device<TAB>title<TAB>ended|kept|not-in-log|stopped-at-end
#                       (30 days; kept = Emby answered but still shows it playing; kept and
#                       not-in-log are tried again a day later)
# .state/sessions.atend device<TAB>item<TAB>position<TAB>since   (players standing at the end now)

SESSIONS_QUIET_MIN=30
SESSIONS_PAUSED_MIN=120
SESSIONS_END_SEC=30

# sessions_quiet [NOW] — Emby's sessions (JSON on stdin) that show something playing and haven't been
# heard from for SESSIONS_QUIET_MIN minutes (SESSIONS_PAUSED_MIN when paused): user id, user,
# device id, device, client, client version, item id, title, media source id (tab separated)
sessions_quiet() {
  jq -r --argjson now "${1:-$(date +%s)}" --argjson quiet "$(( SESSIONS_QUIET_MIN * 60 ))" \
        --argjson pquiet "$(( SESSIONS_PAUSED_MIN * 60 ))" '
    .[]? | select(.NowPlayingItem != null and (.LastActivityDate // "") != "")
    | (if (.PlayState.IsPaused // false) then $pquiet else $quiet end) as $q
    | select(($now - (.LastActivityDate | sub("\\.[0-9]+"; "") | sub("Z$"; "") + "Z" | fromdateiso8601)) >= $q)
    | (.NowPlayingItem) as $i
    | [.UserId, (.UserName // "?"), .DeviceId, (.DeviceName // ""), (.Client // ""), (.ApplicationVersion // ""), $i.Id,
       ([$i.SeriesName, $i.Name] | map(select(. != null and . != "")) | join(" – ")),
       (.PlayState.MediaSourceId // "")]
    | map(tostring | gsub("\t"; " ")) | @tsv'
}

# sessions_at_end [NOW] — Emby's sessions (JSON on stdin) of players that still check in but stand
# within SESSIONS_END_SEC of the end: device id, session id, item id, position, user, device, title
sessions_at_end() {
  jq -r --argjson now "${1:-$(date +%s)}" --argjson quiet "$(( SESSIONS_QUIET_MIN * 60 ))" \
        --argjson end "$(( SESSIONS_END_SEC * 10000000 ))" '
    .[]? | select(.NowPlayingItem != null and (.LastActivityDate // "") != "" and (.PlayState.IsPaused // false | not))
    | select(($now - (.LastActivityDate | sub("\\.[0-9]+"; "") | sub("Z$"; "") + "Z" | fromdateiso8601)) < $quiet)
    | (.NowPlayingItem) as $i | (.PlayState.PositionTicks // 0) as $pos | ($i.RunTimeTicks // 0) as $rt
    | select($rt > 0 and $pos > 0 and $pos >= $rt - $end)
    | [.DeviceId, .Id, $i.Id, ($pos | floor), (.UserName // "?"), (.DeviceName // ""),
       ([$i.SeriesName, $i.Name] | map(select(. != null and . != "")) | join(" – "))]
    | map(tostring | gsub("\t"; " ")) | @tsv'
}

# sessions_logged DEVICE_ID — the sign-in and the play session that device used last, from Emby's
# request log (token<TAB>play session id). Emby's session list doesn't carry the play session, and a
# "stopped" without it is answered OK but leaves the session playing.
sessions_logged() {
  local dir="$NINJARR_DATA/appdata/emby/logs" dev=$1 lines tok psid
  [[ -d "$dir" && -n "$dev" ]] || return 1
  # shellcheck disable=SC2012  # newest log last; Emby names them embyserver.txt and embyserver-<n>.txt
  # (|| true: under bootstrap's pipefail a log file without the device would end this subshell)
  lines=$(ls -tr "$dir"/embyserver*.txt 2>/dev/null | while read -r f; do grep -haF "$dev" "$f" || true; done)
  tok=$(grep -oaP "Device-Id=\Q$dev\E[^ ]*?X-Emby-Token=\W*\K[0-9a-f]{32}" <<<"$lines" | tail -n 1 || true)
  psid=$(grep -oaP "PlaySessionId=\K[0-9a-f]{32}" <<<"$lines" | tail -n 1 || true)
  [[ -n "$tok" && -n "$psid" ]] || return 1
  printf '%s\t%s\n' "$tok" "$psid"
}

# sessions_tidy — end the sessions Emby leaves playing for a player that went away
sessions_tidy() {
  [[ -n "${EMBY_API_KEY:-}" ]] || return 0
  local list f="$ROOT/.state/sessions.tsv" uid user dev dname client ver item title psid msid tok pos body
  local all
  all=$(http GET "$EMBY/Sessions" "" -H "X-Emby-Token: $EMBY_API_KEY") || return 0
  sessions_end_stop "$all"
  list=$(sessions_quiet <<<"$all") || return 0
  [[ -n "$list" ]] || return 0
  while IFS=$'\t' read -r uid user dev dname client ver item title msid; do
    [[ -n "$item" && -n "$uid" ]] || continue
    # a session Emby kept, or one whose device isn't in Emby's log: tried again a day later
    awk -F'\t' -v c="$(( $(date +%s) - 86400 ))" -v d="$dname" -v t="$title" \
      '$1 >= c && $3 == d && $4 == t && ($5 == "kept" || $5 == "not-in-log") { f = 1 } END { exit !f }' "$f" 2>/dev/null && continue
    IFS=$'\t' read -r tok psid < <(sessions_logged "$dev") || { printf '%s\t%s\t%s\t%s\tnot-in-log\n' "$(date +%s)" "$user" "$dname" "$title" >>"$f"; continue; }
    # where Emby has this viewer now — reported back unchanged; without it, leave the session alone
    pos=$(http GET "$EMBY/Users/$uid/Items/$item" "" -H "X-Emby-Token: $EMBY_API_KEY" |
      jq -r '.UserData.PlaybackPositionTicks // 0 | floor') || continue
    [[ "$pos" =~ ^[0-9]+$ ]] || continue
    body=$(jq -cn --arg i "$item" --arg p "$psid" --arg m "$msid" --argjson pos "$pos" \
      '{ItemId: $i, PositionTicks: $pos, PlaySessionId: $p} + (if $m != "" then {MediaSourceId: $m} else {} end)')
    http POST "$EMBY/Sessions/Playing/Stopped" "$body" -H "X-Emby-Token: $tok" \
      -H "X-Emby-Authorization: Emby Client=\"$client\", Device=\"$dname\", DeviceId=\"$dev\", Version=\"$ver\"" >/dev/null || continue
    sleep 2
    if http GET "$EMBY/Sessions" "" -H "X-Emby-Token: $EMBY_API_KEY" |
       jq -e --arg d "$dev" 'any(.[]?; .DeviceId == $d and .NowPlayingItem != null)' >/dev/null; then
      printf '%s\t%s\t%s\t%s\tkept\n' "$(date +%s)" "$user" "$dname" "$title" >>"$f"
    else
      printf '%s\t%s\t%s\t%s\tended\n' "$(date +%s)" "$user" "$dname" "$title" >>"$f"
    fi
  done <<<"$list"
  [[ -f "$f" ]] || return 0
  awk -F'\t' -v c="$(date -d '30 days ago' +%s)" '$1 >= c' "$f" >"$f.tmp" && mv -f "$f.tmp" "$f"
}

# sessions_end_stop SESSIONS_JSON — Emby's remote Stop for players standing still at the end
sessions_end_stop() {
  local f="$ROOT/.state/sessions.atend" log="$ROOT/.state/sessions.tsv" now dev sid item pos user dname title
  local p0 since new=""
  now=$(date +%s)
  while IFS=$'\t' read -r dev sid item pos user dname title; do
    [[ -n "$dev" && -n "$sid" ]] || continue
    p0="" since=""
    read -r p0 since < <(awk -F'\t' -v d="$dev" -v i="$item" '$1 == d && $2 == i { print $3, $4 }' "$f" 2>/dev/null)
    [[ "$p0" == "$pos" && "$since" =~ ^[0-9]+$ ]] || since=$now
    if (( now - since >= SESSIONS_QUIET_MIN * 60 )) &&
       http POST "$EMBY/Sessions/$sid/Playing/Stop" "" -H "X-Emby-Token: $EMBY_API_KEY" >/dev/null; then
      printf '%s\t%s\t%s\t%s\tstopped-at-end\n' "$now" "$user" "$dname" "$title" >>"$log"
      continue
    fi
    new+=$(printf '%s\t%s\t%s\t%s' "$dev" "$item" "$pos" "$since")$'\n'
  done < <(sessions_at_end "$now" <<<"$1")
  printf '%s' "$new" >"$f.tmp" && mv -f "$f.tmp" "$f"
}

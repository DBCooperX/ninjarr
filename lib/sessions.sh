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
# .state/sessions.tsv   at<TAB>user<TAB>device<TAB>title<TAB>ended|kept|not-in-log   (30 days; kept = Emby
#                       answered but still shows it playing; both others are tried again a day later)

SESSIONS_QUIET_MIN=30

# sessions_quiet [NOW] — Emby's sessions (JSON on stdin) that show something playing and haven't been
# heard from for SESSIONS_QUIET_MIN minutes: user id, user, device id, device, client, client version,
# item id, title, media source id (tab separated)
sessions_quiet() {
  jq -r --argjson now "${1:-$(date +%s)}" --argjson quiet "$(( SESSIONS_QUIET_MIN * 60 ))" '
    .[]? | select(.NowPlayingItem != null and (.LastActivityDate // "") != "")
    | select(($now - (.LastActivityDate | sub("\\.[0-9]+"; "") | sub("Z$"; "") + "Z" | fromdateiso8601)) >= $quiet)
    | (.NowPlayingItem) as $i
    | [.UserId, (.UserName // "?"), .DeviceId, (.DeviceName // ""), (.Client // ""), (.ApplicationVersion // ""), $i.Id,
       ([$i.SeriesName, $i.Name] | map(select(. != null and . != "")) | join(" – ")),
       (.PlayState.MediaSourceId // "")]
    | map(tostring | gsub("\t"; " ")) | @tsv'
}

# sessions_logged DEVICE_ID — the sign-in and the play session that device used last, from Emby's
# request log (token<TAB>play session id). Emby's session list doesn't carry the play session, and a
# "stopped" without it is answered OK but leaves the session playing.
sessions_logged() {
  local dir="$NINJARR_DATA/appdata/emby/logs" dev=$1 lines tok psid
  [[ -d "$dir" && -n "$dev" ]] || return 1
  # shellcheck disable=SC2012  # newest log last; Emby names them embyserver.txt and embyserver-<n>.txt
  lines=$(ls -tr "$dir"/embyserver*.txt 2>/dev/null | while read -r f; do grep -haF "$dev" "$f"; done)
  tok=$(grep -oaP "Device-Id=\Q$dev\E[^ ]*?X-Emby-Token=\W*\K[0-9a-f]{32}" <<<"$lines" | tail -n 1)
  psid=$(grep -oaP "PlaySessionId=\K[0-9a-f]{32}" <<<"$lines" | tail -n 1)
  [[ -n "$tok" && -n "$psid" ]] || return 1
  printf '%s\t%s\n' "$tok" "$psid"
}

# sessions_tidy — end the sessions Emby leaves playing for a player that went away
sessions_tidy() {
  [[ -n "${EMBY_API_KEY:-}" ]] || return 0
  local list f="$ROOT/.state/sessions.tsv" uid user dev dname client ver item title psid msid tok pos body
  list=$(http GET "$EMBY/Sessions" "" -H "X-Emby-Token: $EMBY_API_KEY" | sessions_quiet) || return 0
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

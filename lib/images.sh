# shellcheck shell=bash
# ninjarr — the apps' Docker images: which ones ran, and clearing away the ones nothing needs any more.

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
  wanted=$(compose "${ALL_PROFILES[@]}" config --images 2>/dev/null) && [[ -n "$wanted" ]] || return 0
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

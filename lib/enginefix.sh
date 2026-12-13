# shellcheck shell=bash
# ninjarr — AIOStreams with a fixed usenet engine, until AIOStreams ships the fix itself.
#
# The bug: when an encrypted 7z holds a split RAR (common for German 2160p releases), the engine
# reads every RAR part after the first from the first part again (crates/usenet/src/import/
# grouping.rs, entry_layout). Every piece is on usenet and passes its checks, yet playback breaks
# at each join. engine-fix/ rebuilds the engine with nested-join.patch on top of AIOStreams' image.
#
# Which engine an AIOStreams version ships is in its Dockerfile (ARG ENGINE_VERSION). The fixed
# image is built only while that engine's source still has the faulty line; once AIOStreams
# ships a fixed engine, its own image is used again. ENGINE_FIX='no' in ninjarr.env turns it off.
#
# .state/enginefix: "<aiostreams tag> <engine version> fix|stock" — the last decision, kept so an
# update without GitHub access (or a rerun) doesn't need to ask again.

ENGINE_FIX_STATE="$ROOT/.state/enginefix"
ENGINE_FIX_BUG='let parent = &volumes[e.runs[0].member as usize].layout;'

enginefix_tag() { printf '%s' "${AIOSTREAMS_TAG:-$(sed -n "s/^AIOSTREAMS_TAG='\(.*\)'.*/\1/p" "$ROOT/versions.env")}"; }
enginefix_image() { printf 'ninjarr-aiostreams:%s-fix' "$(enginefix_tag)"; }

# enginefix_wanted — whether the running AIOStreams needs the fix; sets ENGINE_FIX_EV, the engine
# version to build
enginefix_wanted() {
  local tag ev raw line
  ENGINE_FIX_EV=
  [[ "${ENGINE_FIX:-yes}" == no ]] && return 1
  tag=$(enginefix_tag); [[ -n "$tag" ]] || return 1
  if [[ -s "$ENGINE_FIX_STATE" ]] && read -r line <"$ENGINE_FIX_STATE" && [[ "${line%% *}" == "$tag" ]]; then
    [[ "$line" == *" fix" ]] || return 1
    ev=${line#* }; ENGINE_FIX_EV=${ev%% *}; return 0
  fi
  raw="https://raw.githubusercontent.com"
  ev=$(curl -fsSL --max-time 20 "$raw/Viren070/AIOStreams/$tag/Dockerfile" 2>>"$LOG" \
         | sed -n 's/^ARG ENGINE_VERSION=\(v[0-9][0-9.]*\)$/\1/p' | head -n 1)
  [[ -n "$ev" ]] || { warn "couldn't look up which engine AIOStreams $tag ships — using its own image"; return 1; }
  local src; src=$(curl -fsSL --max-time 20 "$raw/AIOStreams/engine/$ev/crates/usenet/src/import/grouping.rs" 2>>"$LOG") \
    || { warn "couldn't read the source of AIOStreams' engine $ev — using its own image"; return 1; }
  mkdir -p "$ROOT/.state"
  if [[ "$src" == *"$ENGINE_FIX_BUG"* ]]; then
    printf '%s %s fix\n' "$tag" "$ev" >"$ENGINE_FIX_STATE"; ENGINE_FIX_EV=$ev; return 0
  fi
  printf '%s %s stock\n' "$tag" "$ev" >"$ENGINE_FIX_STATE"
  info "AIOStreams $tag ships engine $ev, which reads split archives inside encrypted ones right — ninjarr's engine fix is no longer needed"
  return 1
}

# enginefix_build — builds the fixed image when it's wanted and not here yet; succeeds when it's
# the one to run. Any failure falls back to AIOStreams' own image (playback of the affected
# releases stays broken, everything else works).
enginefix_build() {
  local ev img tag
  enginefix_wanted || return 1
  ev=$ENGINE_FIX_EV img=$(enginefix_image); tag=$(enginefix_tag)
  if ! docker image inspect "$img" >/dev/null 2>&1 \
     || [[ "$(docker image inspect -f '{{index .Config.Labels "ninjarr.enginefix"}}' "$img" 2>/dev/null)" != "$(enginefix_sum)" ]]; then
    retry docker pull -q "ghcr.io/viren070/aiostreams:$tag" >>"$LOG" 2>&1 || true
    if ! spin "building AIOStreams with the fixed engine $ev (several minutes, once per AIOStreams version)" \
        docker build -t "$img" --label "ninjarr.enginefix=$(enginefix_sum)" \
          --build-arg "AIOSTREAMS_TAG=$tag" --build-arg "ENGINE_VERSION=$ev" "$ROOT/engine-fix"; then
      warn "the fixed AIOStreams engine could not be built (see $LOG) — using AIOStreams' own image"
      return 1
    fi
  fi
}

# the fix itself, so a changed patch rebuilds the image
enginefix_sum() { cat "$ROOT/engine-fix/Dockerfile" "$ROOT/engine-fix/nested-join.patch" | sha1sum | cut -c1-12; }

# enginefix_current — the fixed image's name, when it's built for the AIOStreams that runs now
enginefix_current() {
  local line img
  [[ "${ENGINE_FIX:-yes}" == no ]] && return 1
  [[ -s "$ENGINE_FIX_STATE" ]] && read -r line <"$ENGINE_FIX_STATE" || return 1
  [[ "$line" == "$(enginefix_tag) "*" fix" ]] || return 1
  img=$(enginefix_image)
  docker image inspect "$img" >/dev/null 2>&1 || return 1
  printf '%s' "$img"
}

# shellcheck shell=bash
# ninjarr — jobs: how Dojo (a container, no Docker access) gets the host to do things.
#
# Dojo drops a one-line request into .state/jobs/queue/<id>; a systemd path unit notices and runs
# `bootstrap.sh run-jobs`, which executes it and writes .state/jobs/<id>/{cmd,status,log}.
# Only the commands below are ever run, with checked arguments — the queue is never executed as
# a shell line.

JOBS_DIR="$ROOT/.state/jobs"
JOB_SERVICES="aiostreams prowlarr sonarr radarr bazarr emby seerr dojo dispatcharr caddy reports"

job_command() { # job_command LINE — prints the bootstrap.sh arguments for an allowed request
  local cmd arg arg2 extra
  read -r cmd arg arg2 extra <<<"$1"
  [[ -z "${extra:-}" ]] || return 1
  case "$cmd" in
    apply)  [[ -z "${arg:-}" ]] && echo install ;;
    try-version)
      # an app ninjarr runs, and a version name (letters, digits, dots, dashes)
      [[ " ${TRY_APPS[*]} " == *" ${arg:-x} "* && "${arg2:-}" =~ ^[A-Za-z0-9._-]{1,64}$ ]] && echo "try-version $arg $arg2" ;;
    revert-version) [[ " ${TRY_APPS[*]} " == *" ${arg:-x} "* && -z "${arg2:-}" ]] && echo "revert-version $arg" ;;
    wire|update|backup|doctor|reboot|fix-imports|check-library|drive-connect|drive-finish|drive-off) [[ -z "${arg:-}" && -z "${arg2:-}" ]] && echo "$cmd" ;;
    restart) [[ " $JOB_SERVICES " == *" ${arg:-x} "* && -z "${arg2:-}" ]] && echo "restart $arg" ;;
    delete-backup)
      [[ -z "${arg2:-}" && "${arg:-}" =~ ^ninjarr-[0-9]{8}-[0-9]{6}\.tar\.gz$ ]] && [[ -f "$(backup_dir)/$arg" ]] && echo "delete-backup $arg" ;;
    restore)
      # only a backup file ninjarr wrote, by name (bootstrap.sh finds it in the backup folder)
      [[ -z "${arg2:-}" && "${arg:-}" =~ ^ninjarr-[0-9]{8}-[0-9]{6}\.tar\.gz$ ]] && [[ -f "$(backup_dir)/$arg" ]] && echo "restore $arg" ;;
    restore-drive)
      # one of ninjarr's backups on Google Drive, by name
      [[ -z "${arg2:-}" && "${arg:-}" =~ $DRIVE_NAME_RE ]] && echo "restore-drive $arg" ;;
    replace-file|keep-file)
      # a file that broke while playing, by its short id from .state/cutcheck.review
      [[ -z "${arg2:-}" && "${arg:-}" =~ ^[0-9a-f]{12}$ ]] && echo "$cmd $arg" ;;
    report-replace|report-dismiss)
      # a viewer's problem report that waits for you, by its id (.state/reports/out/<id>.json)
      [[ -z "${arg2:-}" && "${arg:-}" =~ ^[0-9a-f]{16}$ ]] && echo "$cmd $arg" ;;
    debug)
      # every app's logs on one title (lib/debug.sh): its words joined by dots, and how many hours back
      [[ "${arg:-}" =~ ^[A-Za-z0-9.]{1,100}$ && "${arg2:-}" =~ ^(24|72|168)$ ]] && echo "debug $arg $arg2" ;;
    settings) [[ -z "${arg:-}" ]] && echo settings ;;
    *) return 1 ;;
  esac
}

# jobs_settle — with the runner's lock held no job is running: one still marked so was cut off (power,
# a kill). Until it's settled, Dojo takes no new job ("another job is still running").
jobs_settle() {
  local st
  for st in "$JOBS_DIR"/*/status; do
    [[ -f "$st" && "$(<"$st")" == running ]] || continue
    echo failed >"$st"; printf '\n(stopped: the machine restarted or the job was cut off)\n' >>"${st%/status}/log"
  done
}

# jobs_settle_idle — the same from the 5-minute pass, which also runs right after a start: Dojo can't
# hand in the job that would start the runner while an old one still looks busy
jobs_settle_idle() (
  [[ -d "$JOBS_DIR" ]] || return 0
  exec 9>"$JOBS_DIR/.lock"
  flock -n 9 || return 0            # a job really is running
  jobs_settle
)

# run-jobs: works through the queue, one job at a time, until it's empty
run_jobs() {
  local tee_to=${1:-} q id line args rc
  mkdir -p "$JOBS_DIR/queue"
  exec 9>"$JOBS_DIR/.lock"
  flock -n 9 || return 0            # another runner is at it; it picks up new jobs too
  jobs_settle
  while :; do
    q=$(find "$JOBS_DIR/queue" -maxdepth 1 -type f -not -name '.*' -printf '%T@ %p\n' 2>/dev/null | sort -n | head -n 1 | cut -d' ' -f2-)
    [[ -n "$q" ]] || break
    id=$(basename "$q")
    [[ "$id" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || { rm -f "$q"; continue; }
    # take it out of Dojo's reach first, then check it's a plain file (never follow a link Dojo planted)
    mv -f "$q" "$JOBS_DIR/.taking" 2>/dev/null || continue
    if [[ -L "$JOBS_DIR/.taking" || ! -f "$JOBS_DIR/.taking" ]]; then rm -f "$JOBS_DIR/.taking"; continue; fi
    line=$(head -c 300 "$JOBS_DIR/.taking" | head -n 1); rm -f "$JOBS_DIR/.taking"
    # a fresh folder of our own for each job (Dojo can't write here; an id used before is refused)
    mkdir "$JOBS_DIR/$id" 2>/dev/null || continue
    printf '%s\n' "$line" >"$JOBS_DIR/$id/cmd"
    date -Is >"$JOBS_DIR/$id/started"
    if ! args=$(job_command "$line"); then
      echo "refused: '$line' is not something ninjarr runs" >"$JOBS_DIR/$id/log"
      echo "failed" >"$JOBS_DIR/$id/status"; continue
    fi
    echo running >"$JOBS_DIR/$id/status"
    rc=0
    # shellcheck disable=SC2086  # args is a checked, space-separated command from job_command
    if [[ -n "$tee_to" ]]; then
      NINJARR_COLOR=1 NINJARR_UNATTENDED=1 "$ROOT/bootstrap.sh" $args 2>&1 | tee "$JOBS_DIR/$id/log" || rc=$?   # pipefail: rc is bootstrap's
    else
      NINJARR_COLOR=1 NINJARR_UNATTENDED=1 "$ROOT/bootstrap.sh" $args >"$JOBS_DIR/$id/log" 2>&1 || rc=$?
    fi
    date -Is >"$JOBS_DIR/$id/finished"
    [[ "$args" == reboot ]] || host_status 2>/dev/null || true   # a restart comes within seconds: write its result first
    if (( rc == 0 )); then echo ok >"$JOBS_DIR/$id/status"; else echo "failed" >"$JOBS_DIR/$id/status"; fi
  done
  # keep the last 50 jobs
  find "$JOBS_DIR" -mindepth 1 -maxdepth 1 -type d -not -name queue -printf '%T@ %p\n' | sort -rn | tail -n +51 | cut -d' ' -f2- | xargs -r rm -rf
}

# The systemd units that run the queue whenever Dojo adds something
install_jobs_runner() {
  mkdir -p "$JOBS_DIR/queue"; chmod 700 "$ROOT/.state" "$JOBS_DIR"
  command -v systemctl >/dev/null && [[ -d /run/systemd/system ]] || { info "no systemd — Dojo's buttons work only while bootstrap.sh runs"; return 0; }
  cat >/etc/systemd/system/ninjarr-jobs.service <<EOF
[Unit]
Description=ninjarr: run what Dojo asked for
After=docker.service

[Service]
Type=oneshot
ExecStart=$ROOT/bootstrap.sh run-jobs
EOF
  cat >/etc/systemd/system/ninjarr-jobs.path <<EOF
[Unit]
Description=ninjarr: watch for Dojo's requests

[Path]
PathExistsGlob=$JOBS_DIR/queue/*
Unit=ninjarr-jobs.service

[Install]
WantedBy=multi-user.target
EOF
  if ! { systemctl daemon-reload && systemctl enable --now ninjarr-jobs.path >/dev/null 2>&1; }; then
    warn "could not start the Dojo job runner (ninjarr-jobs.path)"
  fi
}

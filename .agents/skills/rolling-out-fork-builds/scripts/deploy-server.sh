#!/bin/bash
# Swap a staged T3 runtime (stamped $T3_VER) into place and restart the service, rolling back if unhealthy.
# Usage: [T3_VER=<version>] deploy-server.sh <mac|vm|linux> <staged-runtime-dir> <log-file> [delay-seconds]
# T3_VER defaults to the version this host runs. In mac mode the script hands itself to launchd and returns at once.
set -u
trap '' HUP
unset T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT T3CODE_HOME

MODE="${1:?}"; STAGE="${2:?}"; LOG="${3:?}"; DELAY="${4:-0}"
# T3 kills everything an agent started when the agent's CLI exits, setsid and nohup jobs included, and the
# restart below ends that CLI. Run by launchd, this script is not the agent's process and outlives it.
if [ "$MODE" = mac ] && [ -z "${T3_DEPLOY_JOB:-}" ]; then
  python3 - "$0" "$@" <<'EOF' || { echo "could not hand the deploy to launchd; nothing changed"; exit 1; }
import os, plistlib, subprocess, sys, tempfile, time
script, mode, stage, log, *rest = sys.argv[1:]
label = f"com.t3tools.t3code.deploy-{int(time.time())}-{os.getpid()}"
plist = os.path.join(tempfile.mkdtemp(prefix="t3-deploy-"), f"{label}.plist")
env = {key: os.environ[key] for key in ("HOME", "PATH", "T3_VER") if os.environ.get(key)}
with open(plist, "wb") as file:
    plistlib.dump({
        "Label": label,
        "ProgramArguments": ["/bin/bash", os.path.abspath(script), mode, os.path.abspath(stage), os.path.abspath(log), *rest],
        "EnvironmentVariables": {**env, "T3_DEPLOY_JOB": label, "T3_DEPLOY_PLIST": plist},
        "RunAtLoad": True,
    }, file)
subprocess.run(["launchctl", "bootstrap", f"gui/{os.getuid()}", plist], check=True)
print(f"deploy handed to launchd as {label}; follow {os.path.abspath(log)}")
EOF
  exit 0
fi
exec >>"$LOG" 2>&1
if [ -n "${T3_DEPLOY_JOB:-}" ]; then
  # Unloading the job kills this shell, so it is the last thing to happen.
  trap 'rm -rf "$(dirname "$T3_DEPLOY_PLIST")"; launchctl bootout "gui/$(id -u)/$T3_DEPLOY_JOB"' EXIT
fi
log() { echo "[$(date +%T)] $*"; }
notify() {
  case "$MODE" in
    mac) osascript -e "display notification \"$1\" with title \"T3 server deploy\"" >/dev/null 2>&1 || true ;;
    linux) notify-send "T3 server deploy" "$1" >/dev/null 2>&1 || true ;;
  esac
}
finish() { log "RESULT: $1"; notify "$1"; exit "${2:-0}"; }

RT="$HOME/.t3/runtime"
TV="${T3_VER:-$(sed -n 's/.*"activeVersion": *"\([^"]*\)".*/\1/p' "$RT/service-state.json")}"
[ -n "$TV" ] || finish "no activeVersion in $RT/service-state.json; nothing changed" 1
V="$RT/versions/$TV"; UD="$HOME/.t3/userdata"
TS=$(date +%Y%m%d-%H%M%S); BK="$RT/backups/$TS"
case "$MODE" in
  mac) PORT=3773 ;;
  vm) PORT=3780 ;;
  linux) PORT=3773 ;;
  *) finish "unknown mode $MODE" 1 ;;
esac

restart_service() {
  if [ "$MODE" = mac ]; then
    launchctl kickstart -k "gui/$(id -u)/com.t3tools.t3code.service"
  else
    systemctl --user restart t3code.service
  fi
}
server_pid() {
  python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["pid"])' "$UD/server-runtime.json" 2>/dev/null || echo none
}
healthy() {
  local deadline=$(( $(date +%s) + 240 )) pid
  while [ "$(date +%s)" -lt "$deadline" ]; do
    pid=$(server_pid)
    if [ "$pid" != "$OLD_PID" ] && [ "$pid" != none ] && kill -0 "$pid" 2>/dev/null \
      && [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/")" = 200 ]; then
      log "server healthy: pid=$pid"; return 0
    fi
    sleep 3
  done
  return 1
}

log "deploy start; mode=$MODE stage=$STAGE backup=$BK"
# Self-host deploys: let the agent's final reply persist before the restart ends its turn.
sleep "$DELAY"

for p in t3 .install-complete client node_modules resource-monitor; do
  [ -e "$STAGE/$p" ] || finish "staged runtime incomplete ($p missing); nothing changed" 1
done
[ -x "$STAGE/t3" ] || finish "staged t3 not executable; nothing changed" 1
mkdir -p "$BK" || finish "cannot create $BK; nothing changed" 1

log "backing up statev2.sqlite (read-only online backup)"
if ! python3 - "$UD/statev2.sqlite" "$BK/statev2.sqlite" <<'EOF'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
dst.close()
src.close()
EOF
then finish "DB backup failed; nothing changed" 1; fi
[ -s "$BK/statev2.sqlite" ] || finish "DB backup empty; nothing changed" 1
log "DB backup ok ($(du -h "$BK/statev2.sqlite" | cut -f1))"

OLD_PID=$(server_pid)
log "old server pid=$OLD_PID"

mv "$V" "$BK/$TV" || finish "could not move old runtime aside; nothing changed" 1
if ! mv "$STAGE" "$V"; then
  mv "$BK/$TV" "$V" || finish "runtime MISSING; old copy at $BK/$TV" 1
  finish "could not move new runtime in; restored old" 1
fi
log "runtime swapped; restarting service"
restart_service || log "service restart returned non-zero"

if ! healthy; then
  log "new server not healthy; rolling back runtime"
  mv "$V" "$BK/failed-$TV" || log "could not move failed runtime aside"
  [ ! -e "$V" ] || finish "rollback FAILED: could not move new runtime out of $V; old copy at $BK/$TV, DB backup $BK/statev2.sqlite" 1
  mv "$BK/$TV" "$V" || finish "rollback FAILED: runtime missing; old copy at $BK/$TV, DB backup $BK/statev2.sqlite" 1
  OLD_PID=$(server_pid)
  restart_service
  if healthy; then finish "new server failed; rolled back to previous build. If the new build migrated the DB, restore $BK/statev2.sqlite (see $LOG)" 1; fi
  finish "new server failed AND rollback not healthy. To restore the DB: stop the service, copy $BK/statev2.sqlite over $UD/statev2.sqlite, delete its -wal and -shm files, start the service (see $LOG)" 1
fi
if VER=$("$V/t3" --version 2>&1); then log "installed: $VER"; else log "WARNING: installed t3 --version failed, though the server is healthy"; fi
# Keep one server backup per host. Failed deploys keep them all.
for d in "$RT"/backups/[0-9]*-[0-9]*; do
  [ "${d##*/}" = "$TS" ] || { rm -rf "$d" && log "removed older backup $d"; } || log "could not remove $d"
done
finish "T3 $MODE server updated to $(cat "$V/.build-commit" 2>/dev/null || echo "an unrecorded commit") (backup: $BK)"

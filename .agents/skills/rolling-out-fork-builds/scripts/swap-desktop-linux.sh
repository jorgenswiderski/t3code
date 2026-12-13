#!/bin/bash
# DISRUPTIVE: quits the desktop app, swaps in the staged AppImage and relaunches it.
# Agent sessions keep running (they belong to t3code.service, not the app); only the window closes.
# Usage: swap-desktop-linux.sh [<main-electron-pid>]   (omit the pid when the app isn't running)
set -euo pipefail
APP="$HOME/Applications/T3-Code-Desktop.AppImage"; STAGE="$HOME/Applications/.T3-Code-Desktop.staging.AppImage"
BK="$HOME/.t3/runtime/backups/desktop-$(date +%Y%m%d-%H%M%S)"; PID="${1:-}"
[ -f "$STAGE" ] || { echo "nothing staged at $STAGE; nothing changed"; exit 1; }
# The AppImage mounts at /tmp/.mount_T3-*; its main process is the one t3code there without --type=.
running() { for e in /proc/[0-9]*/exe; do case "$(readlink "$e" 2>/dev/null)" in /tmp/.mount_T3-*/t3code) return 0 ;; esac; done; return 1; }
if [ -n "$PID" ]; then
  case "$(readlink "/proc/$PID/exe")" in /tmp/.mount_T3-*/t3code) ;; *) echo "pid $PID is not the desktop app; nothing changed"; exit 1 ;; esac
  kill -TERM "$PID"
  for _ in $(seq 1 30); do running || break; sleep 1; done
  running && { echo "app did not quit; nothing changed"; exit 1; }
fi
mkdir -p "$BK"
mv "$APP" "$BK/" || { echo "could not move old app aside; nothing changed"; exit 1; }
mv "$STAGE" "$APP" || { mv "$BK/$(basename "$APP")" "$APP"; echo "swap failed; restored old app"; exit 1; }
echo "installed new AppImage; old app at $BK"
# An agent's shell has no display variables, and anything it starts dies with the agent's systemd scope when
# the server restarts. A transient user unit gets the session's environment and outlives both.
systemd-run --user --collect --quiet --unit="app-t3code-desktop-$(date +%s)" "$HOME/.local/bin/t3code-desktop"
for _ in $(seq 1 30); do running && break; sleep 1; done
running || { echo "app did NOT relaunch; old app at $BK"; exit 1; }
echo "app relaunched"
for d in "$HOME"/.t3/runtime/backups/desktop-*; do
  [ "$d" = "$BK" ] || rm -rf "$d" || echo "could not remove older app backup $d"
done

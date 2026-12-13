#!/bin/bash
# DISRUPTIVE: quits the desktop app, swaps in the staged AppImage and relaunches it.
# Agent sessions keep running (they belong to t3code.service, not the app); only the window closes.
# Usage: swap-desktop-linux.sh [<main-electron-pid>]   (omit the pid only when the app isn't running)
set -euo pipefail
APP="$HOME/Applications/T3-Code-Desktop.AppImage"; STAGE="$HOME/Applications/.T3-Code-Desktop.staging.AppImage"
BK="$HOME/.t3/runtime/backups/desktop-$(date +%Y%m%d-%H%M%S)"; PID="${1:-}"; UNIT="app-t3code-desktop-$(date +%s)"
[ -f "$STAGE" ] || { echo "nothing staged at $STAGE; nothing changed"; exit 1; }
# The AppImage mounts at /tmp/.mount_T3-*; every process of the app (main, zygote, gpu, renderers) runs t3code there.
running() { for e in /proc/[0-9]*/exe; do case "$(readlink "$e" 2>/dev/null)" in /tmp/.mount_T3-*/t3code) return 0 ;; esac; done; return 1; }
# An agent's shell has no display variables, and anything it starts dies with the agent's systemd scope when
# the server restarts. A transient user unit gets the session's environment and outlives both.
launch() { systemd-run --user --collect --quiet --unit="$UNIT" "$HOME/.local/bin/t3code-desktop"; }
if [ -n "$PID" ]; then
  case "$(readlink "/proc/$PID/exe" 2>/dev/null)" in /tmp/.mount_T3-*/t3code) ;; *) echo "pid $PID is not the desktop app; nothing changed"; exit 1 ;; esac
  kill -TERM "$PID" 2>/dev/null || true
  for _ in $(seq 1 30); do running || break; sleep 1; done
fi
running && { echo "the desktop app is still running (pass its main pid); nothing changed"; exit 1; }
mkdir -p "$BK"
mv "$APP" "$BK/" || { launch || true; echo "could not move old app aside; nothing changed"; exit 1; }
mv "$STAGE" "$APP" || { mv "$BK/$(basename "$APP")" "$APP"; launch || true; echo "swap failed; restored old app"; exit 1; }
echo "installed new AppImage; old app at $BK"
launch
# Nothing ran before the launch, so a running app now is the new one; it must also stay up, not exit at once.
for _ in $(seq 1 30); do running && break; sleep 1; done
sleep 5
if ! running || [ "$(systemctl --user show -p ActiveState --value "$UNIT")" != active ]; then
  echo "app did NOT relaunch; old app at $BK (journalctl --user -u $UNIT)"; exit 1
fi
echo "app relaunched"
for d in "$HOME"/.t3/runtime/backups/desktop-*; do
  [ "$d" = "$BK" ] || rm -rf "$d" || echo "could not remove older app backup $d"
done

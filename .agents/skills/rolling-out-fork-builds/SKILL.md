---
name: rolling-out-fork-builds
description: Build this fork and install it on the developer's own machines - the MBP's T3 server and desktop app, the T3 server in the agent-sandbox Lima VM, and the Fedora PC's T3 server and desktop app. Use when asked to roll out, deploy, install or update the fork, or to say whether a change needs a client update, a server update or both.
---

# Roll out fork builds

This fork runs on three hosts. Each runs the T3 server as a service from
`~/.t3/runtime/versions/<version>`. The MBP and the Fedora PC also have the desktop app.
Run `uname -sm` to see which host you are on. From the Fedora PC there is no
`limactl` and no route to the MBP, so a rollout started there covers Fedora only.

The version is the one the service launcher runs, and it can differ by host:
`activeVersion` in `~/.t3/runtime/service-state.json`. The runtime scripts read it there, so
pass `T3_VER` only to override it. Commands below that need it in a path use `$T3_VER`; set it first:

```bash
export T3_VER=$(jq -r .activeVersion ~/.t3/runtime/service-state.json)
```

The runtime scripts also take `T3_ARCH` (default `arm64`; Fedora is `x64`).

| Host                             | Server                                   | Port | Restart                    | Client                                                      |
| -------------------------------- | ---------------------------------------- | ---- | -------------------------- | ----------------------------------------------------------- |
| MBP (macOS arm64)                | launchd `com.t3tools.t3code.service`     | 3773 | `launchctl kickstart -k`   | `/Applications/T3 Code (Beta).app`, id `com.t3tools.t3code` |
| VM `agent-sandbox` (Linux arm64) | `systemctl --user` unit `t3code.service` | 3780 | `systemctl --user restart` | none                                                        |
| Fedora PC (Linux x64)            | `systemctl --user` unit `t3code.service` | 3773 | `systemctl --user restart` | `~/Applications/T3-Code-Desktop.AppImage` (see below)       |

On Fedora, the desktop app starts through `~/.local/bin/t3code-desktop`, which gives it
its own data dir (`~/.t3-desktop`) and turns off auto-update. The service is paired
into it as an environment.

Reach the VM with `limactl shell agent-sandbox -- bash -lc '...'` and filter
its noise with `2>&1 | grep -v linux-node-modules`. It starts in the MBP's current
folder when that exists in the VM, so give VM paths absolutely. Its `/home/lima/workspace/t3code`
is this same repository mounted from the MBP, so local branches are visible there.
The VM user's home is `/home/lima.linux` on the VM's own disk, so `~/.t3` and
`~/.cache` there are separate from the MBP's.

## Restarts end work, so ask first

This is the developer's real install, not a dev server. AGENTS.md's dev-server rules
don't cover it; the developer asking for a rollout is what makes these restarts OK.
Get their approval before each step marked DISRUPTIVE, and say what it interrupts.
Build and stage steps touch nothing live and need no approval.

- **MBP server deploy** ends every agent session on the MBP, including yours,
  because each provider process is a child of the server. List the running threads
  (`t3_thread_list` with `allProjects`, active statuses) when asking. Always do it last.
- **VM server deploy** ends agent sessions in the VM. Check
  `pgrep -af '^claude |codex'` there first.
- **Fedora server deploy** interrupts every agent turn on Fedora, including yours. List
  the running threads as for the MBP, and do it last. T3 resumes interrupted turns after
  the restart. Each agent runs in a systemd scope that the server stops on shutdown, so
  anything you start from your own shell dies with it, `setsid` and `nohup` included.
  That's why the Fedora deploy and relaunch go through `systemd-run --user`.
- **Desktop app swap** closes the window only; agents keep running.

## 1. Decide what needs updating

The runtime archive carries the server and the web client it serves, so a server
deploy also updates browsers that use that server. The desktop app has its own copy
of the web client.

- `apps/server`, `native`, or any package the server uses (most of `packages/`):
  server deploys on every host.
- `apps/web`, `packages/client-runtime`, `packages/contracts`, `packages/shared`:
  server deploys on every host (for browsers) and the desktop apps.
- `apps/desktop` only: the desktop app.
- `apps/mobile`: neither; that ships through the app stores.
- Compare against what is installed. The last build's commit is in
  `~/.t3/runtime/versions/<version>/.build-commit` (missing on builds before Dec 2026).
  Otherwise check the latest `~/.t3/runtime/deploy-*.log` and the journal.
- If a feature changes a contract both sides read, deploy the server before clients
  where you can. A new client on an old server can lose new settings silently.

Before building, check that `main` still has the merges the developer expects:
on Dec 1 a `git reset` in the VM dropped two merges from `main` and a rollout nearly
shipped without them. Compare `git log --first-parent` with what is deployed.

## 2. Build (non-disruptive)

Scripts are in this skill's `scripts/`. Builds go in a detached worktree at the
target commit, never in the main checkout:

```bash
git worktree add --detach .claude/worktrees/rollout-<sha> <sha>
```

Run these as background tasks. Mac builds share the checkout, so run them in sequence;
the VM build runs alongside them.

- **Desktop** (if needed, first): `scripts/build-desktop.sh <worktree>` prints the DMG path.
- **Mac server**: `scripts/build-runtime.sh <worktree> mac ~/.t3/runtime/versions/$T3_VER/resource-monitor <out-dir>`
- **Fedora** (desktop first, then server, in the same worktree). Fedora lacks two tools
  the build expects. `scripts/fedora-shims/` stands in for both: `dpkg-query` answers from
  `rpm` for libatomic's license note, and `patchelf` runs through `uvx`. Put the shims
  on `PATH` for the runtime build; `build-desktop-linux.sh` adds them itself. The desktop
  script also lifts the release build's glibc 2.39 limit (the AppImage only runs on the
  host that built it) and skips the `.deb`, which `fpm` can't build on Fedora. It undoes
  both edits when it exits.

  ```bash
  K=~/Code/t3code/.agents/skills/rolling-out-fork-builds/scripts
  export T3_ARCH=x64 PATH="$K/fedora-shims:$PATH"
  $K/build-desktop-linux.sh <worktree>   # prints the AppImage path
  $K/build-runtime.sh <worktree> linux ~/.t3/runtime/versions/$T3_VER/resource-monitor <out-dir>
  ```

- **VM server**: Linux arm64 only builds on Linux arm64, so build inside the VM, in a
  clone on the VM's own disk at `~/.cache/t3-runtime-build/src`. Pipe the script in on stdin:

```bash
limactl shell agent-sandbox -- bash -lc 'B=~/.cache/t3-runtime-build; rm -rf $B; mkdir -p $B
  cat > $B/build-runtime.sh; chmod +x $B/build-runtime.sh
  git clone -q --no-hardlinks /home/lima/workspace/t3code $B/src && git -C $B/src checkout -q --detach <sha> || exit 1
  T3_VER=$(sed -n "s/.*\"activeVersion\": *\"\([^\"]*\)\".*/\1/p" ~/.t3/runtime/service-state.json)
  nice -n 10 $B/build-runtime.sh $B/src linux ~/.t3/runtime/versions/$T3_VER/resource-monitor $B/release > $B/build.log 2>&1
  echo "vm exit=$?"; tail -4 $B/build.log' < scripts/build-runtime.sh 2>&1 | grep -v linux-node-modules
```

`build-runtime.sh` sets the server's version to `$T3_VER` for the build and then restores
it. The service launcher runs `versions/$T3_VER`, and the server refuses to start when its
own version differs. Without the stamp the deploy rolls back. The VM has 8 GiB and
thrashes under load, so keep `nice` and don't run two VM builds at once.

## 3. Stage and verify (non-disruptive)

Pick a marker: a string literal the change adds that ships in both the server and the web
client (a new setting key works). Staging fails if the marker is missing, which catches
a stale or cached build.

- Mac: `scripts/stage-runtime.sh <out-dir>/t3-$T3_VER-darwin-arm64.tar.gz <sha> <marker>`
- VM (`<version>` is the VM's own):

  ```bash
  limactl shell agent-sandbox -- bash -s -- /home/lima.linux/.cache/t3-runtime-build/release/t3-<version>-linux-arm64.tar.gz <sha> <marker> \
    < scripts/stage-runtime.sh 2>&1 | grep -v linux-node-modules
  ```

- Desktop: `scripts/stage-desktop.sh <dmg> <marker>` copies the app to `/Applications/.T3-staging.app`.
- Fedora: `scripts/stage-runtime.sh <out-dir>/t3-$T3_VER-linux-x64.tar.gz <sha> <marker>`,
  and `scripts/stage-desktop-linux.sh <appimage> <marker>`, which copies the app to
  `~/Applications/.T3-Code-Desktop.staging.AppImage`.

Each runtime prints `STAGED <dir>`; pass that dir to the deploy. Also check the marker is
absent from the installed build (`~/.t3/runtime/versions/<version>`), or it proves nothing.

`~/.t3/runtime/deploy-server.sh` on each host should match this skill's
`scripts/deploy-server.sh`. Check, and copy it over where it differs:

```bash
diff scripts/deploy-server.sh ~/.t3/runtime/deploy-server.sh || cp scripts/deploy-server.sh ~/.t3/runtime/
limactl shell agent-sandbox -- cat /home/lima.linux/.t3/runtime/deploy-server.sh 2>/dev/null | diff scripts/deploy-server.sh - \
  || limactl shell agent-sandbox -- tee /home/lima.linux/.t3/runtime/deploy-server.sh < scripts/deploy-server.sh >/dev/null
```

It backs up `statev2.sqlite`, swaps the runtime, restarts the service, and rolls back on
its own if the new server isn't healthy within 4 minutes. Rollback restores the old
runtime but not the database, so if the new build migrated it, the log says to restore
the backup by hand, and that must happen before the next deploy prunes it. After a
successful deploy it deletes the host's older server backups, so only this deploy's remains. Its log ends with a `RESULT:` line.

## 4. Deploy (DISRUPTIVE: one approval per step)

Order: VM server, then desktop app, then MBP server. On Fedora: desktop app, then server.
The MBP and Fedora servers go last, against the server-first advice above, because their
deploy ends your turn. The new desktop app meets the old server for about a minute.

Auto mode has blocked `swap-desktop.sh` even after the developer approved the step in a
question, because the approval didn't name the command. When you ask, quote each exact
command, so one answer covers both the developer and the classifier.

**VM server.** Run it in the foreground from an MBP background task. Under
`setsid nohup` the script dies when the VM shell closes, and auto mode blocks `systemd-run`.

```bash
limactl shell agent-sandbox -- bash /home/lima.linux/.t3/runtime/deploy-server.sh vm <staged-dir> /home/lima.linux/.t3/runtime/deploy-vm-<date>.log 0; echo "exit=$?"
limactl shell agent-sandbox -- cat /home/lima.linux/.t3/runtime/deploy-vm-<date>.log
```

**Desktop app.** `scripts/swap-desktop.sh` quits the app, moves the old one to
`~/.t3/runtime/backups/desktop-<ts>/`, installs the staged one and relaunches it. Once
the new app is running it deletes older `desktop-*` backups.

**MBP server.** This ends your session. Make it your last tool call: start the deploy
with a 60-second delay, then write your final message straight away so it saves before
the restart. Say in it that a macOS notification will show the result.

```bash
bash ~/.t3/runtime/deploy-server.sh mac <staged-dir> ~/.t3/runtime/deploy-mac-<date>.log 60
sleep 2; cat ~/.t3/runtime/deploy-mac-<date>.log
```

The script hands itself to launchd and returns at once. Don't start it with `nohup` or
`setsid` instead: when your CLI exits, T3 also kills the detached jobs it started. On Dec 28
that stopped a deploy right after the restart, before its health check and rollback.

The next session can check `~/.t3/runtime/deploy-mac-<date>.log` for the `RESULT:` line.

**Fedora desktop app.** Find the app's main process: the `/tmp/.mount_T3-*/t3code`
process without `--type=`. Confirm it with `readlink /proc/<pid>/exe` and pass its PID.
The script checks the PID again, quits the app, moves the old AppImage to
`~/.t3/runtime/backups/desktop-<ts>/`, and relaunches the new one with `systemd-run --user`.
Started from your shell, the app couldn't open a window (no display variables there) and
would die at the next server restart.

```bash
scripts/swap-desktop-linux.sh <pid>
```

**Fedora server.** This interrupts your turn. Make it your last tool call and start the
deploy with a 60-second delay. `systemd-run` runs it as a user unit outside your agent's
scope, so the restart can't kill it halfway, and it gets a desktop notification.

```bash
systemd-run --user --collect --quiet --unit=t3-deploy-<ts> \
  bash ~/.t3/runtime/deploy-server.sh linux <staged-dir> ~/.t3/runtime/deploy-fedora-<date>.log 60
sleep 2; cat ~/.t3/runtime/deploy-fedora-<date>.log
```

## 5. Clean up

Remove the build worktree, `~/.cache/t3-runtime-build` in the VM, the build output,
and any `/Applications/.T3-staging.app`, `~/Applications/.T3-Code-Desktop.staging.AppImage`
or `~/.t3/runtime/staging-*` left by a step you didn't run.

Keep at most one backup of each kind per host in `~/.t3/runtime/backups/`: the newest
server backup (a timestamp folder holding the database and the old runtime, about 1.3 GB
on the MBP, 5 GB or more in the VM and on Fedora) and, on the MBP and Fedora, the newest
`desktop-*` app backup.
The scripts prune older ones after each successful step. A failed or rolled-back step
prunes nothing, because its backups may be needed to recover. Once the host is healthy
again, delete all but the newest of each kind without asking.

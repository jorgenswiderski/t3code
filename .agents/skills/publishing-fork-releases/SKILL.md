---
name: publishing-fork-releases
description: Build, verify and publish a private release of Jorgen's fork from origin/main on the Fedora release host. Use after a successful upstream integration, after a no-op sync or for a standalone fork release. Does not restart machines.
---

# Publish a fork release

Run on the Fedora host. A blocked integration stops the release. A no-op integration can still leave fork changes to publish. Keep the previous feed available until the entire new release passes.

## Pin the candidate

- Confirm origin is `jorgenswiderski/t3code`, the fork is public and the release workflow still uses only standard GitHub runners. Fetch origin/main and pin its full SHA. Verify the requested integration is included. Compare with the last published SHA and the installed runtime's `.build-commit` where available. Stop on unexplained missing deployed changes.
- Use the private release directory `~/.local/share/t3-fork-releases`. Only its `current` directory should be served via Tailscale HTTPS. Keep the age identity at `~/.config/t3-fork-releases/identity`, outside that tree. If the feed or key is missing, distinguish an intentional first setup from lost state. Never replace a lost identity silently.
- Read `current/release.json` for the previous commit, version and run ID. Skip an already published SHA. Require the previous commit to be an ancestor. On first setup use the common ancestor of the deployed build and origin/main after accounting for any divergence.
- Check for an existing run for this SHA before dispatch. Use the matching successful run if its artifacts are still available and its inputs match. Avoid overlapping publishers.

## Build privately

Derive only the public recipient with `age-keygen -y "$identity"`. Never send the identity to GitHub. Dispatch from main with the previous commit as `base` and the public recipient as `recipient`.

```bash
gh workflow run fork-release.yml -R jorgenswiderski/t3code --ref main \
  -f base="$base" -f recipient="$recipient"
```

Track the exact run through completion. Check its repository, workflow, event, branch, head SHA, attempt and job conclusions. Require a successful check job and four successful packaging jobs (Linux x64, Linux ARM64, macOS ARM64 and Android). The version is `1.0.<run_number>`. Never mix attempts or reuse a published version. If any job fails, report the failed step and leave the feed alone.

## Stage and promote

1. Use a new private staging directory beside `current` on the same filesystem. Download only this run's four artifact ZIPs via the GitHub Actions artifact API. Verify each ZIP against its GitHub SHA-256 digest before unpacking. Decrypt each `<key>.tar.age` with `age -d -i "$identity"` into a separate temporary tar before extracting. On macOS, skip regular AppleDouble metadata entries only for expected assets (flat `._<asset>` names and magic bytes `00 05 16 07`). Reject unexpected paths, duplicate names, links and special files. Extract as an unprivileged user.
2. For each of `linux-x64`, `linux-arm64` and `darwin-arm64`, place `t3-<version>-<key>.tar.gz` under `v<version>/`. Generate `SHA256SUMS` there from the three archives. Include both Linux Docker save archives there with their own checksums. Add `t3-<version>-android.apk` to the same directory and checksums. Verify with Android SDK `apksigner verify --print-certs` and `aapt dump badging` that it matches the preview certificate SHA-256 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`, package `com.t3tools.t3code.preview`, version name and version code (run number + 1). Link the APK as `android.apk` at the feed root using a hard link or copy. Keep the previous version directory available for in-flight downloads.
3. Place desktop assets, blockmaps and `latest-linux.yml`, `latest-linux-arm64.yml`, `latest-mac.yml` at the feed root. Parse each manifest. Linux manifests may list an unshipped Debian package. Remove only that entry, require the single matching AppImage and set the legacy `path` and `sha512` from its original entry. Check the version, local asset names, file sizes and SHA-512 digests against the actual files. Require the right AppImage per Linux architecture and both DMG and ZIP for macOS. Keep the Mac desktop out of unattended installation until signing and upgrade have been verified on that Mac.
4. Write `release.json` with commit, version and run ID. Under a local publication lock, recheck origin/main and the previous feed have not changed. If either moved, stop and reassess. On Fedora atomically exchange the staged directory with `current` using `mv --exchange --no-copy -T` or rename into an absent `current` for first publication. Keep the previous directory for rollback.
5. Read back the manifests, release metadata and checksums over the configured tailnet HTTPS URL. Verify downloads, including the stable Android URL against the versioned APK checksum, before declaring success. On failure restore the previous feed and report the problem. Never expose the feed through Funnel, public GitHub Releases or a public container registry.

Report the release version, source commit, upstream baseline, workflow link, tested platforms, behavior changes and any rollout limitations. Publication makes an update available. Machine installation and restarts are separate. Android users open the private `android.apk` URL and confirm installation. Only matching preview installs can update in place. The debug certificate alone cannot establish provenance.

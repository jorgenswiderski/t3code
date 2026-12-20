# Decisions: Android releases for the fork

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Reuse the Android preview signing identity

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1B, 2026-12-19)
- **Stakes touched:** data and exposure, reliability
- **Work-up:** A dedicated private key and package would isolate the fork but require reconnecting servers. Jorgen chose the existing preview package and debug certificate to support in-place upgrades. The debug key is widely available, so only install APKs verified against the private feed.

### 2. Keep the Android release on the private channel

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, longevity
- **Work-up:** Build the Expo client used for the previous APK with upstream Expo updates disabled. An automatic upstream download could replace fork code. Publish one APK for ARM64 phones and x86-64 emulators with an increasing Android version code. Android still asks before installation.

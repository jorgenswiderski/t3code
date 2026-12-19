# Decisions: automatic releases for the fork

Org setting: version 1, section "default".
Personal loosenings in force: none.

### 1. Use standard GitHub-hosted runners on the public fork

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (1A, 2026-12-19)
- **Stakes touched:** cost, data and exposure
- **Work-up:** A. Standard GitHub-hosted runners cover Linux x64, Linux ARM64 and macOS ARM64 without consuming private repository minutes while the fork stays public. B. A private workflow on the Fedora sandboxed runner can cover Linux x64 but adds orchestration and depends on that PC being online. The pool advises against attaching it directly to a public repository. A wins. No paid runner fallback.

### 2. Where machines fetch private releases

- **Level:** Decide
- **Status:** open: not yet answered
- **Stakes touched:** cost, reliability, data and exposure
- **Work-up:** A. Serve verified releases from the Fedora PC over Tailscale HTTPS. It already has HTTPS available and needs no new hosting subscription. Clients need tailnet access and retry while the PC is offline. B. Use managed private storage with an HTTPS gateway. This works independently of the PC but requires access management and may incur storage and transfer charges. Recommend A for the personal fleet.
- **Status:** approved by Jorgen Swiderski (2A, 2026-12-19)

### 3. Use a fork-specific release pipeline

- **Level:** Decide
- **Status:** approved by Jorgen Swiderski (3A, 2026-12-19)
- **Stakes touched:** reliability, longevity
- **Work-up:** A. Keep upstream workflow files intact and run focused change checks, critical regression tests and native package smoke tests before publication. B. Adapt the full upstream CI matrix to standard runners and maintain it across merges. A fits the personal fleet and avoids maintaining jobs for services the fork does not ship.

### 4. Private transfer from the public workflow

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** data and exposure, reliability
- **Work-up:** Encrypt each tested native package set to an age public recipient supplied by the release host. Retain ciphertext in Actions for one day. Direct uploads to the public fork expose binaries, and connecting hosted runners to the tailnet requires extra access. This uses the encrypted transfer shown in 1A and keeps decryption on Fedora. A missed download requires a fresh build.

### 5. Release versions and container distribution

- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability, longevity
- **Work-up:** Use 1.0.<workflow run number> and record the source SHA. Unlike reusing upstream tags this supports multiple releases between syncs. Keep the workflow identity stable. Deliver a native Docker image archive per Linux architecture through the same private mirror instead of adding a registry and its credentials.

### 6. Found in review: recovering when Fedora misses the one-day download window

- **Finding on:** entry 4
- **Level:** Note
- **Status:** decided by the agent (Note)
- **Stakes touched:** reliability
- **Work-up:** The reviewer flagged the rebuild needed after a day offline. A longer retention would reduce retries but keep large encrypted archives on GitHub longer. Keep one day because the release agent runs on Fedora during the build and can dispatch again without losing a published release. Changing the retention is a single workflow setting.

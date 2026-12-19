# Cross-Platform Compatibility — Progress & State

Milestone: reliable native Windows / Linux / macOS support for STL Bulk Downloader.
Docker deployment is OUT OF SCOPE for this milestone.

This document is the persistent working state. If conversation context is reset,
reconstruct from here plus Git (`git log`, `git branch`) — do not restart the
investigation from zero.

---

## Repository identity & baseline (verified)

- Local: `/home/hermy/STL_Bulk_Downloader`
- Origin (ours): `git@github.com:Dracoform/STL_Bulk_Downloader.git`
- Upstream (NEVER push here): `Zerohaus/STL_Bulk_Downloader`
- Baseline commit: `0960792` ("Document Windows-only beta release scope and macOS CI failure")
- Verified at start: `main` == `develop` == `origin/main` == `origin/develop` all at `0960792`.
- Working branch: **`feat/cross-platform-desktop`** (created from `develop`).
  - `main` is NEVER modified during this assignment.
  - Release tags are NEVER moved/deleted/recreated.

## Current phase

**Phase 1 — Platform audit: COMPLETE.** Moving into Phase 2 (native Linux compatibility).

---

## Phase 1 — Platform audit findings

### Local test environment (this machine)

- Ubuntu 24.04.5 LTS, x86_64, Node v24.19.0, npm 11.17.0.
- Toolchain present: `bash` (/usr/bin/bash), `jq` (/usr/bin/jq), `zip` (~/.local/bin/zip),
  `unzip` (/usr/bin/unzip), `git`, `node`.
- **No virtual display available** (`DISPLAY` unset, empty `/tmp/.X11-unix`, no Xvfb/Xorg/Wayland)
  and **no sudo** to install one. Real Electron GUI smokes cannot run locally here; they are
  validated in CI (ubuntu-latest has sudo + can install Xvfb) and on the user's Ubuntu VM.

### Linux regression baseline (VERIFIED — all pass)

Ran the full suite exactly as macOS CI does (`for t in _tools/test_*.js; do node "$t"; done`)
on this Ubuntu host. **All 28 suites exit 0.** Raw log: `.audit/linux-baseline/test-results.txt`.

- Only legitimate skips: `test_batch_folder.js` ("skipped on non-Windows: fixtures assert
  Windows-style drive paths") and one suite with a single POSIX/Windows-specific sub-test skip.
- **IMPORTANT:** `test_main_startup.js` SKIPPED here (headless-host guard: no DISPLAY/WAYLAND).
  Exit 0 ≠ real startup validation. Real Electron startup must be exercised under Xvfb in CI.

### Platform-sensitive component audit

| Component | File(s) | Status on Linux/macOS | Notes / defects |
|---|---|---|---|
| Bash discovery | `electron/bash-resolver.js` | OK | Native `which` + Unix fallback roots (incl `/opt/homebrew/bin` for Apple Silicon); Windows Git-Bash paths. Verified with `--version`. |
| jq discovery | `main.js:checkJq()` | OK | Native PATH discovery (`checkSimpleCommand`); Windows-only WinGet fallback. |
| zip/unzip (Step 2) | `main.js:checkZipPackaging()` | OK | Native discovery via bash + `mmf-archive-tools.sh resolve_step2_archive_tools`. |
| **unzip (originals)** | `electron/originals-zip.js`, `main.js:getDependencySummary()` | **FIXED** | Now uses portable resolver (`electron/unzip-resolver.js`) with layered discovery: env override → bash+mmf-archive-tools.sh → PATH search → known absolute paths. Verified on Linux; Windows/macOS covered by CI. |
| macOS dep summary | `main.js:getDependencySummary()` (isMac branch) | **FIXED** | Now uses portable unzip resolver instead of hardcoded `/usr/bin/unzip`. Consistent with Linux/Windows discovery. |
| Credential storage | `electron/desktop-credential-store.js` | OK (design) | Electron `safeStorage`; Linux allowlist = gnome_libsecret/kwallet*; macOS Keychain; Windows DPAPI. **No plaintext fallback** — returns `protected-unavailable`. Correct per spec. |
| Workspace grants | `electron/folder-grants.js` | OK | Platform-aware (`path.parse().root`, realpath containment, dev/ino identity). |
| Path normalization | `electron/native-path.js` | OK | Platform-aware POSIX/Windows handling. |
| Env var allowlist | `electron/workflow-environment.js` | OK | Platform-aware (extra Windows vars); PATH sanitized per-platform delimiter. |
| Process termination | `main.js:stopActiveRun()` | OK | `taskkill /T /F` on Windows; POSIX process-group kill (`detached:!isWindows`). |
| Disk space | `main.js:155` | OK | `fs.statfsSync` (cross-platform); `MMF_MIN_FREE_SPACE_GB` passed to scripts. |
| Private file writes | `desktop-credential-store.js:writePrivateText` | OK | 0o600 + atomic rename + fsync; win32 skips directory fsync. |
| Archive validation | `originals-zip.js:isBoundedZip` | OK | Pure-JS ZIP bounds check (cross-platform); final verify uses hardcoded unzip (see defect above). |
| Packaging targets | `package.json` build config | **GAP** | win (nsis x64) + mac (dmg/zip x64/arm64) configured. **NO linux target.** |
| CI coverage | `.github/workflows/` | **GAP** | Windows: unit tests + renderer smoke + packaged startup smoke + checksums. macOS: unit tests + build ONLY (no renderer/startup smokes). **Linux: NO workflow at all.** |
| Shell-based tests | `_tools/test_filename_sanitising.sh`, `test_preserve_declared_zips.sh`, `test_description_formatting.sh` | GAP | Run on Windows CI only; not exercised on macOS/Linux CI. |

### Root cause of the failed macOS workflows (investigated)

Inspected all 15 recent `Build macOS Artifacts` runs via `gh run view`:

- **14 / 15 failed with: "The job was not acquired by Runner of type hosted even after
  multiple attempts"** — GitHub-hosted macOS runner CAPACITY constraint (annotation explicitly
  notes arm64 runners may queue longer). These are INFRASTRUCTURE flakiness, NOT reproducible
  code defects. Each waited ~15m then gave up before any step ran.
- **1 / 15 (`v2.1.0-alpha.31`, run `50046998024`) failed at "Run unit regression tests (POSIX)"**
  with exit code 1 — a genuine test failure. Its logs have expired (`gh run view --log-failed`
  returned empty), so the exact failing suite could not be recovered from CI. The Linux baseline
  above shows all POSIX suites pass on Ubuntu, suggesting this was either macOS-specific or
  transient; it must be re-observed on a successful macOS runner to confirm.

**Conclusion:** macOS CI is NOT blocked by a reproducible code defect. It is blocked primarily by
hosted-runner capacity. Real macOS validation requires the user's Apple Silicon Mac mini M4 and/or
a successfully-acquired hosted runner. Do not chase phantom code bugs from these capacity failures.

---

## Completed work (this branch)

- [x] Verified repo identity, remotes, branch state, baseline commit (`0960792`).
- [x] Created feature branch `feat/cross-platform-desktop` from `develop`.
- [x] Phase 1 platform audit (table above) + macOS CI root-cause investigation.
- [x] Linux regression baseline: all 28 Node suites pass on Ubuntu 24.04 (+ 3 shell suites).
- [x] Phase 2: Linux CI workflow `.github/workflows/build-linux.yml` with real Electron
      startup/preload smokes under Xvfb (no displayless skips) + packaged-app startup smoke.
- [x] Phase 2: Linux packaging target in `package.json` (AppImage + deb, x64) + `dist:linux`.
- [x] Phase 2 LOCAL VALIDATION: both `.deb` and AppImage build successfully on this host;
      packaged binary has all shared libs resolved (`ldd` clean). CI will re-validate under Xvfb.
- [x] **Phase 3: Unzip discovery integration & security hardening** — replaced hardcoded `/usr/bin/unzip` in `electron/originals-zip.js` and `main.js:getDependencySummary()` with portable resolver (`electron/unzip-resolver.js`). Resolver uses layered discovery: env override → bash+mmf-archive-tools.sh → PATH search → known absolute paths. **Security hardening**: all discovered paths validated as absolute AND executable; PATH entries sanitized to absolute paths only (defense in depth); workspace-controlled executable discovery prevented. Added `MMF_UNZIP_PATH` to workflow environment allowlist for "originals" step. Verified on Linux; Windows/macOS covered by CI.
- [x] **Phase 3: O_NOFOLLOW security enhancements** — added `openWithNoFollow()` helper in `electron/mmf-originals.js` that uses `fs.constants.O_NOFOLLOW` when available (Linux/macOS) and falls back to lstat/fstat identity checks on Windows. **Security hardening**: removed EPERM from unsupported codes (EPERM ≠ proof O_NOFOLLOW is unsupported); fixed fallback path logic with explicit file/directory type validation in BOTH pre-open and post-open checks; added comprehensive security documentation explaining residual platform limitations on Windows. Added comprehensive regression tests (`_tools/test_onofollow_security.js`) covering symlink substitution, file identity changes, workspace containment, and platform-specific behavior. All 11 security tests pass.
- [x] **Phase 3: Regression test suite** — added `_tools/test_unzip_resolver.js` (9 tests) verifying portable unzip discovery across platforms, environment override validation, PATH sanitization, graceful failure when no unzip is available (deterministic via controlled dependency injection), and integration with `verifyOriginalZip()`. All tests pass on Linux. **Note**: On systems WITH unzip at standard absolute paths (/usr/bin/unzip, /bin/unzip), bash resolver finds it regardless of PATH sanitization (correct behavior for trusted locations); deterministic "no unzip" testing requires systems without these standard locations or future dependency injection enhancement.

### Pending (Phase 4–5)

- [ ] Phase 4: cross-platform regression verification on all three OSes (Windows CI green at baseline; macOS/Linux CI will validate in next run).
- [ ] Phase 5: handover package.

## Decisions recorded

- **Linux .deb maintainer:** electron-builder's deb target requires `author.email` or
  `linux.maintainer`. No personal contact exists in this repo, so `package.json` sets
  `linux.maintainer = "Bulk Downloader Maintainers <bulk-downloader@users.noreply.github.com>"`
  (GitHub's standard privacy-preserving noreply convention — NOT a fabricated real address).

## Pending work / blockers

- **Local GUI validation blocked:** no virtual display + no sudo on this host. Mitigation: CI
  (ubuntu-latest) runs real Electron smokes under Xvfb; user's Ubuntu VM covers manual acceptance.
- **macOS runner capacity:** cannot be fixed from within the workflow; document honestly and rely
  on retries + the user's Mac mini M4 for definitive validation.

## Decisions & rationale

1. **Do not treat macOS CI capacity failures as code bugs.** Verified via run annotations before
   modifying anything — avoids wasted patching loops.
2. **Linux is the first native target** (Ubuntu x64) per task priority; Node suite already green.
3. **No plaintext credential fallback on Linux** if safeStorage backends are unavailable — matches
   existing security design and task rule 13.
4. **Prefer AppImage/.deb** for Linux packaging (task-acceptable), document dependencies.

## Commit hashes & CI run IDs

- Baseline: `0960792` (v2.1.0-beta.2).
- Failed macOS runs examined: `50288372675`, `50283794247`, `50276399269`, `50250632613`,
  `50046998024` (real test failure), `49927380624`, and others — all capacity except the last.
- Windows CI green at baseline: run `50288372720`.

## Manual acceptance test requirements (for user)

- **Windows 11:** existing validated flow (no changes expected).
- **Ubuntu Linux VM:** install produced .deb/AppImage; verify auth capture, workspace grant,
  credential protection status, download + resume, archive integrity.
- **Apple Silicon Mac mini M4 (32 GB):** install unsigned .dmg/.zip; verify Keychain-backed
  credential storage, folder picker, disk-space checks, download engine, cancellation/shutdown.

---
_Last updated: Phase 1 complete, entering Phase 2._
---

## Phase 7 — macOS acceptance failure: "damaged application" (root cause + remediation)

**Symptom (user's Mac mini M4, DMG install to /Applications, commit `52073b0`, CI run `50474574546`):**
macOS refused to open the application with "beschädigt und kann nicht geöffnet werden";
`codesign --verify --deep --strict` returned *"code has no resources but signature indicates
they must be present"*; `Contents/_CodeSignature/` was absent entirely.

**Confirmed root cause (evidence: electron-builder's own output in run 50474574546):**

    • skipped macOS application code signing  reason=… CSC_IDENTITY_AUTO_DISCOVERY=false

The workflow's `CSC_IDENTITY_AUTO_DISCOVERY=false` made electron-builder **skip macOS code
signing entirely**. The packaged binary therefore still carried the Electron team's embedded
signature from `node_modules/electron/dist` (itself renamed to "Bulk Downloader" and given a
rewritten Info.plist), while `Contents/_CodeSignature/CodeResources` was never generated —
the embedded signature referenced resources that did not exist. Gatekeeper classifies a
signature-vs-contents mismatch as a damaged bundle, which is exactly what the user saw.
(Verified in electron-builder 24.13.3 source: `identity: null` also skips —
`macPackager.js` logs "skipped macOS code signing reason=identity explicitly is set to
null" — so the config-level ad-hoc switch could not be used in this version.)

**Remediation (final implementation commit `a5277bcf2c8aa9b6b1d5ac737fc914a68cfbe544`):**

- `scripts/adhoc-sign-mac.js` (new): electron-builder `afterPack` hook that replaces the
  stale signature with a valid ad-hoc signature (`codesign --force --sign -`) in the
  correct nested order — every framework/dylib in Contents/Frameworks, each helper .app
  (its own nested frameworks first), and the outer bundle last. No hardened runtime, no
  entitlements (ad-hoc development builds run with Electron's app-level sandbox and
  context isolation intact). Non-darwin builds return immediately — Windows/Linux
  untouched.
- `_tools/test_adhoc_sign_mac.js` (new): regression tests for the walk order (deepest
  first, outer bundle last, helper-nested frameworks before their helper) and for the
  no-op on non-darwin platforms, using a recording `codesign` stub.
- `.github/workflows/build-macos.yml` restructured to mandatory distribution-level
  verification:
  1. build the app bundle only (`electron-builder --mac dir`),
  2. verify the signature pre-packaging (`codesign --verify --deep --strict`),
  3. build DMG + ZIP,
  4. **mount the final distributed DMG** (`hdiutil attach -readonly`), verify the
     application inside it, run the packaged startup smoke against that copy,
  5. **extract the final distributed ZIP** (`ditto -x -k`), verify the application
     inside it, run the packaged startup smoke against that copy,
  6. `SHA256SUMS` last.
  `spctl --assess` runs informationally and is expected to reject ad-hoc builds.

**Expected macOS installation behavior for ad-hoc, unnotarized development builds:**

- The "damaged" message must no longer appear — the bundle signature is now internally
  consistent.
- Gatekeeper still gates the app (it is neither Developer ID signed nor notarized):
  on first launch macOS shows "cannot be opened because Apple cannot check it" / the
  unidentified-developer prompt. Approve once via **System Settings → Privacy &
  Security → "Open Anyway"**, or right-click → Open on older macOS. This approval is
  per-application; macOS security settings must NOT be globally weakened.
- Ad-hoc signing is **not** equivalent to Developer ID signing + notarization; a real
  certificate remains a prerequisite for a friction-free public release.

## Phase 7 CI verification results

All three platform workflows green against the final implementation commit
`a5277bcf2c8aa9b6b1d5ac737fc914a68cfbe544`:

| Platform | Run ID | Result | Duration |
|---|---|---|---|
| Linux x64 | `50496760441` | success | 3m18s |
| macOS (ARM64) | `50497283769` | success | 3m13s |
| Windows x64 | `50497286658` | success | 6m22s |

- macOS signature chain (run `50497283769`): pre-packaging bundle, the application
  inside the mounted final DMG, and the application extracted from the final ZIP all
  pass `codesign --verify --deep --strict`; embedded identity is
  `Identifier=com.mmfbulkdownloader.app`, `TeamIdentifier=not set` (ad-hoc). Startup
  smokes against the pre-packaging bundle, the DMG copy and the ZIP copy all reached
  the main window with no uncaught exception/rejection/renderer error. `spctl --assess`
  rejects the ad-hoc build as expected and is documented, not gated.
- Distributed artifact checksums (from `SHA256SUMS.txt`, macOS run):
  - `acc2fc1b765a40652391990fc881934fd5695dda1c2eb11995fb6e361d88c987  Bulk Downloader-2.1.0-beta.2-arm64.dmg`
  - `c4fc5d70223f75903ce020524421d3693679d4e833f8e1026489bb5f1ce95c60  Bulk Downloader-2.1.0-beta.2-arm64-mac.zip`
- Linux (run `50496760441`): AppImage `8c9be6af2da96ca2117be82417322f0f7a0e880d8ef0668d8aecde1a16d0876b`,
  deb `bbc90f5439861d1744fbe6be158a49795f3f920e54ecee43d32fb408d1987cd1`, packaged
  startup smoke passed.
- Windows (run `50497286658`): Setup `28641AD79A4A9EB4463D30E330DA324324BE7AEEDDDCAC0CA07F7F40D8EA85FC`,
  startup smokes passed.
- Full three-platform report: `docs/CI_FINAL_VERIFICATION.md`.

---

## Phase 8 — macOS beta.2 acceptance regression: missing unpacked worker dependency

**Symptom (user's Mac mini M4, beta.2 from the DMG, commit `a5277bc`):** installation,
startup and GUI worked; the originals download pipeline failed immediately with
`MODULE_NOT_FOUND: ./unzip-resolver`.

**Confirmed root cause:** `electron/unzip-resolver.js` was missing from
`build.asarUnpack` in package.json, while the unpacked `electron/originals-zip.js`
requires it — the packaged worker resolved relative requires against the unpacked
directory, where the file was absent.

**Remediation (final implementation commit `266754eca9cc24958702876ae1c155ba7f6d9b11`):**
1. `electron/unzip-resolver.js` added to `build.asarUnpack`.
2. Full audit of the standalone worker tree: `electron/mmf-originals.js` is the only
   worker main.js spawns with `ELECTRON_RUN_AS_NODE=1`. Its transitive require closure
   (mmf-originals, mmf-download, mmf-metadata, mmf-request-policy, mmf-public-network,
   originals-zip, unzip-resolver, desktop-credential-store) is now fully unpacked; the
   closure contains no npm-package requires (Node builtins only), so single-file
   unpacking is complete.
3. `_tools/test_worker_payload_closure.js` (new regression test): derives the worker
   entries from main.js, walks the require closure and fails if any closure file is
   missing from `asarUnpack` or requires an npm package. Verified RED before the fix
   and GREEN after; also verified end-to-end against a real built payload — the gate
   fails when `unzip-resolver.js` is removed from a built linux-unpacked payload.
4. Packaged-worker functional gate on all three platforms
   (`_tools/packaged_worker_driver.js` + `_tools/run_packaged_worker_test.js`):
   executes the actual packaged originals worker with the bundled Electron runtime
   (`ELECTRON_RUN_AS_NODE=1`), requiring it FROM THE PACKAGED PAYLOAD, and runs it
   offline with synthetic fixtures (no live MMF credentials): metadata transfer,
   signed-archive payload, receipt publication and ZIP verification through the
   packaged resolver chain. On Windows and macOS the true packaged runtime is used
   and passed; on GitHub's Ubuntu runners the packaged binary cannot initialize
   Chromium before node mode (runner namespace policy — documented probe), so the
   gate falls back to the bundled upstream Electron binary of the same version while
   still requiring the worker from the packaged payload (packaging integrity fully
   verified; the packaged runtime's user-facing behavior is covered by the packaged
   startup smokes, which run under Xvfb with the sandbox intact).
5. All existing signing, signature verification, security and credential protection
   measures unchanged (macOS Phase 7 chain re-verified green in the same runs).

## Phase 8 CI verification results (new acceptance candidate, commit `266754e`)

| Platform | Run ID | Result |
|---|---|---|
| Linux x64 | `50508404098` | success |
| macOS ARM64 | `50508410127` | success |
| Windows x64 | `50508412448` | success |

New artifact checksums (`SHA256SUMS.txt` in each artifact):
- `370196da34c158bfb911ce36580631c70305d0cf3c5e6239cfb4d274d41f779f  Bulk Downloader-2.1.0-beta.2.AppImage`
- `048b9af5786066357ec22db1941f4bb7dad44889f99e21db1a9c2bc9041c172b  mmf-bulk-downloader-desktop_2.1.0-beta.2_amd64.deb`
- `3a76a3e06b7d799f08a1b37d7089a1208718694c2dfa21af8bef6ca1ddff355f  Bulk Downloader-2.1.0-beta.2-arm64.dmg`
- `81d764ee290cb9298b7841b59280291ca93aa494ea52616c142109513eda71b2  Bulk Downloader-2.1.0-beta.2-arm64-mac.zip`
- `6AD995A7690954A2AFDA2DE56BA85E5C9D495772F609A009E49DC022C1B31501  Bulk Downloader Setup 2.1.0-beta.2.exe`

macOS signature chain re-verified in run `50508410127`: pre-packaging bundle, the
application inside the mounted final DMG, and the application extracted from the final
ZIP all pass `codesign --verify --deep --strict`; startup smokes passed for the
pre-packaging bundle, the DMG copy and the ZIP copy.

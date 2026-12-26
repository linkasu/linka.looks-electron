# Build dependency security gate

## Scope and frozen resolutions

This deliverable addresses the original 28 development/build-tree Dependabot alerts.
Build tools process external inputs and participate in releases; “development” does
not mean harmless. The advisory fixture is
`scripts/ci/fixtures/dependency-advisories.json`; the security contract checks every
matching lock entry, including nested copies.

- vite **7.3.7 → 7.3.8**: #690.
- vitest / @vitest/mocker **4.1.5 → 4.1.12**, coverage-v8 also **4.1.12**:
  #467, #456, #557.
- esbuild **0.27.7 → 0.28.2**: #292.
- postcss-selector-parser **7.1.5 → 7.2.1**: #595, #704.
- smol-toml **1.8.0 → 1.9.1**: #584.
- tar **7.5.24 → 8.2.1**: #619, #623, #624, #629, #630, #631, #632, #633,
  #634, #637, #638, #639, #640, #641, #642, #643, #682, #683.
- minimatch **9.0.9 / 10.2.6 → 11.0.27** only in the selected newer-major
  branches: #606, #627.

The three owner-approved security/migration overrides supplement, not replace,
the existing semver, archiver/readdir-glob and pinned eyelog overrides:

```json
{
  "tar@<8.0.2": "8.2.1",
  "minimatch@>=7.0.0 <11.0.8": "11.0.27",
  "@electron/rebuild": {
    "node-gyp": "13.2.0"
  }
}
```

Root node-gyp is also 13.2.0. Its engine requirement raises the project Node floor
to `>=22.22.2 <23.0.0`. Supported CI/hooks remain Node **22.22.2 / npm 10.9.7**,
with `packageManager: npm@10.9.7` and npm engines `>=10.9.0 <11.0.0`.
Safe minimatch **3.1.5** and **5.1.9** copies retain their paths, versions and older
CJS API; this is not a blanket minimatch-major replacement.

Electron **43.8.4**, electron-builder/app-builder-lib **26.16.1** and
@electron/rebuild **4.2.1** remain frozen. No production dependency, SDK/model pin,
packaging filter, account behavior or user-data format is changed by this gate.

## Why node-gyp migrated

Tar 8 is not a drop-in replacement for tar 7's streaming extraction API.
`pipeline(source, tar.extract(options))` without `file` or `input` rejects with
`extract needs input or file`. The intermediate candidate really failed this
contract; that failure was not waived.

Upstream node-gyp 13.2.0 uses the tar 8 async `input` API and drains the remaining
download after archive extraction so checksum validation covers the **entire**
response, including trailing bytes. The tar suite exercises this flow and the
file-based create/extract calls used by app-builder-lib. The matcher suite calls
actual builder consumers, including partial traversal and ordered exclusions.
The worker suite checks the consumer-resolved node-gyp factory, `parseArgv`,
`todo` and async command surface, and executes the real Electron rebuild worker
with a harmless `list` command and a private empty directory.

### Temporary resolver exception (not a toolchain upgrade)

The owner authorized pinned **npm 11.21.3 only as an isolated, temporary lock
generator** after npm 10.9.7 reproducibly crashed in Arborist peer resolution
(`edgesOut`). See the approved planning record `NPM-RESOLVER-DIAGNOSIS.md`.
No global npm, CI, hooks or supported runtime was upgraded. There was no
`--force`, `--legacy-peer-deps`, peer suppression or handwritten lock-entry patch.

The final scoped node-gyp resolution needed a standard npm generation sequence:
temporarily declare the already-present @electron/rebuild 4.2.1 as a root dev
dependency in the disposable generator tree, generate, restore the original
manifest byte-for-byte, and run lock-only install again. The resulting manifest
adds no direct dependency. Clean **npm 10.9.7** `ci --ignore-scripts`, `npm ls --all`
and installed-version/lock contracts were independently checked for Task 1.
Generator success alone is never compatibility evidence.

## Required software-only evidence

Both existing **CI** and the new **Dependency compatibility** workflow must pass
for this deliverable. This acceptance requirement does not alter branch protection.
No failed contract, compilation, load or timeout is an allowed skip.

Five pure suites run in fast Linux and both Windows contract paths, and in the
macOS matrix: security, tar, minimatch, node-gyp worker and cold-process
orchestration. The last suite starts only ordinary Node children to check
success, nonzero exit, timeout, the SIGTERM handler, and cleanup/retention with an
owned grandchild; it does not compile, download headers, import Electron or
initialize a GUI.

After approved locked Electron provisioning, hosted Linux unit, Windows native,
macOS arm64 (`macos-26`) and macOS x64 (`macos-15-intel`) run:

```sh
node scripts/ci/node-gyp-cold-rebuild.mjs
```

Each invocation creates **two separate new private fixtures and header devDirs**:

1. Actual root node-gyp 13.2.0 CLI rebuilds a tiny N-API C++ addon for Node 22.22.2
   using `https://nodejs.org/dist`.
2. The actual @electron/rebuild IPC worker uses its consumer-resolved node-gyp
   13.2.0 for the installed, lock-matched Electron version, with the upstream
   argument layout and default `https://www.electronjs.org/headers` endpoint.

Both use ordinary node-gyp TLS/checksum verification, assert that the generated
build config selects their private downloaded headers, and assert the compiled
addon's exported `ok: true` value. Electron loading uses only the installed vendor
binary with **`ELECTRON_RUN_AS_NODE=1`**, checking its actual version and native
architecture. There is no GUI launch, prebuilt addon substitute, shared header
cache, app SDK/model build, profile access or user-data cleanup.

Commands have bounded waits and captured output. Nonzero exit, timeout, runtime
error and interruption trigger termination of only the invocation's own process
group (POSIX) or PID tree (Windows), before failed-command cleanup is considered.
POSIX waits for the owned group to disappear; a remaining group, including
unreaped zombies, is unconfirmed after the bounded deadline. Windows attempts
`taskkill /T /F` only while the owned parent has not been observed exiting.
An already-exited parent or unsuccessful tree termination is **not** proof that
its descendants stopped.

On Darwin, [XNU's group walk](https://raw.githubusercontent.com/apple-oss-distributions/xnu/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/kern/kern_sig.c)
can report `EPERM` for a zombie-only group; initial-kill `EPERM` and uncertain
probes remain unconfirmed and are polled until `ESRCH` or the cleanup deadline.

Unconfirmed termination always rejects with `cleanupUnsafe` and retains the
private fixture. This is a failing gate, not a successful cleanup or waived
compilation failure. The hosted runner ultimately owns any remaining processes;
the helper does **not** claim it proved their demise. Successful trusted
node-gyp/worker commands rely on upstream normal completion awaiting compiler
children. This is not containment for arbitrary daemonized or deliberately
detached subprocesses. No Windows Job Object/native containment is implemented.

`test-results/dependency-toolchain/result.json` records actual checkout SHA,
event SHA, separate event/PR head SHA, SHA-256 of the lock bytes, OS/architecture,
resolved consumer versions and build/load results. In existing PR CI the checkout
may be a synthetic merge: **its SHA must not be relabeled as the PR head**.
Failures also record `cleanupUnsafe` and the retained private fixture path when
termination could not be confirmed.
The macOS workflow explicitly checks out the review head. Per-phase output is
bounded to 131,072 characters per stream; failure messages are bounded too. JSON/log evidence
is uploaded on success or failure with seven-day retention. No environment dump,
credentials or signing material belongs in these artifacts.

## Status and separate release gates

Task 1's pure contracts passed **46/46** at reviewed source
`cfc752cb3fa0663b709a135a5b27679ca763778b`. That is not native qualification of the
new Task 2 source. **Current exact-source CI runs and cold native results remain
pending** until this diff is reviewed and separately published by the primary
session. Record the resulting run URLs, checkout/head SHAs and lock digest from
the artifacts before accepting this deliverable; an earlier green SHA is not proof.

These are software-only dependency checks, not physical hardware qualification,
signed macOS packaging, notarization, installer/update compatibility or release
authorization. Existing full CI (including Windows app/package tests) remains
required. Merge, post-merge scanner confirmation of the original 28 alerts,
signed macOS predictor/candidate workflows and installer/upgrade gates require
their separate approvals and exact-byte evidence. No signed workflow, production
environment, release upload, alert dismissal or branch-rule change is authorized
by this work. New or residual advisories must be investigated, not silently waived.

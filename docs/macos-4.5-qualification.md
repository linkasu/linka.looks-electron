# macOS 4.5: qualification in progress

This is an evidence ledger, not release approval. Public delivery remains Windows
4.5.0 / macOS 3.3.1 until signed candidates, genuine upgrade and publication gates
succeed. Target application release: 4.5.1.

The signed, build-only Bubble upgrade baseline was captured as 4.5.0 from the
new code and Tobii 0.2.20. No release or tag was created for it; the existing public
v4.5.0 remains immutable. Source version is now 4.5.1 for final candidate builds.
That version change does not qualify or publish any final bytes.

## Confirmed on 24 December 2026

- Public Latest is `v4.5.0`, release ID `492837035`; its `latest-mac.yml` still
  advertises 3.3.1. No public application feed was changed.
- Native Darwin predictor builds and public `base-ru-v1` protocol checks passed on
  both ARM64 and Intel: Actions runs `51556287115` and `51563010176`.
  Runtime source: `ec07b2cd49c1c2c684e6643f0dab75cf5895ebca`.
  These PR artifacts are diagnostic inputs, not production-approved resources.
- The Mac development Bubble lifecycle test passed: main exit, reconnection to
  the same agent and owned fixture cleanup.
- A connected Eye Tracker 5 (`2104:0313`) on the Apple M4 Mac delivered real gaze
  to the main application and Bubble. After main exit, a newly created observer
  received fresh gaze; reopening the application reused the agent.
  Command: `TOBII_HARDWARE_ACCEPTANCE=1 npx playwright test tests/e2e/bubble-hardware.spec.ts`.
  The probe passed with Tobii integration 0.2.18 and again after installing the
  released 0.2.20 archive (1 passed, 6.1 seconds). Both use local development code;
  neither qualifies final signed release bytes.
- The strengthened hardware test no longer prestarts a development helper:
  BackWatch starts it through the application's normal resource resolver. That
  real ET5 run passed too (2 tests, 7.2 seconds), including strict test-owned helper
  cleanup by UID, complete executable path and exact arguments. The test now
  accepts an explicitly selected packaged executable and checks its version and
  native architecture; that signed-byte mode has not yet been executed.
- After the Playwright environment type fix, the current ET5 hardware and Bubble
  lifecycle suites passed together: 4/4 tests, 19.4 seconds. The helper used its
  normal resolver and no gaze coordinates were recorded. This remains development
  evidence, not signed-byte acceptance.
- Earlier hardware probes failed and were not accepted: a bundled dependency
  bypassed the test boundary and left a test-owned USB helper; a later probe
  connected without confirming fresh gaze. The test-owned helper was identified
  by its command, UID and isolated test-profile environment before termination.
  The tracker main subpath is now external, and deterministic tests assert their
  fixture installation. A subsequent operator-present hardware probe passed.
- Independent short Unix control sockets reject public/symlink profiles and
  endpoints. Update preparation waits for remote agent shutdown, not just its
  acknowledgement; timeout prevents installation.

## Shared integration releases

- `0.2.18`: read-only observer, shared/rebased software calibration, preserved
  source timestamps; three-platform CI passed, PR `linka-tobii-electron#2`.
- `0.2.19`: one Darwin helper owner using a kernel-held BSD lock, stale recovery,
  internal native loader and dev-only build tooling; three-platform source CI
  passed, PR `linka-tobii-electron#3`. GitHub TGZ release failed its _packed test_:
  the test incorrectly required package-lock.json, which npm omits from packages.
  Existing immutable tags/packages were not moved or overwritten.
- `0.2.20`: fixes that test distinction and adds packed-layout testing to CI
  before tagging. Runtime code is unchanged from 0.2.19. Published Release run
  `51567848842` passed. Archive asset `933904852`: 1166652 bytes, SHA256
  `998f0e7c2e4653f3a089ba6b9987d0b13bf167a295837c010703c706a955c337`.
  The application uses this exact release URL/integrity. A fresh production-only
  npm audit reported zero vulnerabilities; the lock contains no production
  node-gyp/make-fetch-happen/cacache/glob or installed native-source subpackage.

Both published 3.3.1 ZIPs were downloaded and matched their pinned sizes/SHA256.
Their Info.plist minimum macOS is 12.0, matching the current Electron baseline.
Candidate metadata and native predictor builds explicitly retain that floor;
installation on physical macOS 12 hardware is not claimed.

GitHub could not allocate ARM macOS 15 runners for runs `51571752828` and
`51572816522`: the jobs had no executed steps and capacity-constraint annotations.
Their Intel runtime jobs passed, including the 12.0 deployment-target check.
The ARM workflows now select the documented standard native `macos-26` image
instead; Intel remains `macos-15-intel`. This is a runner-pool change, not Rosetta,
a paid larger runner or a relaxed architecture/OS-floor gate. PR run `51582343310`
subsequently obtained an ARM runner: both native runtime jobs passed, including
the 12.0 deployment-target check. Production
resources still require the separate successful own-main manual workflow;
these PR artifacts do not grant approval.

Windows CI `51576551186` passed static/unit checks but failed the existing packaged
editor save assertion: the archive still referenced `old.png`. Ten runs of the
unchanged scenario against the Mac production bundle passed; this does not
reproduce or dismiss the Windows failure. The original Windows trace lacked DOM
and IPC evidence. Diagnostic run `51582343205` passed 20 native Windows tests;
all ten pre-save snapshots and all twenty save calls had zero pending images,
with no old-image save or IPC error. That does not establish the original cause.
The dedicated Windows stand could not be reached by MCP or its DNS name.

A separate deterministic reproduction exposed a test-helper bug: a hidden
image-rendering window could receive Bubble IPC instead of the main window and
mask the primary failure during cleanup. The focused test failed before the
helper fix; both Bubble lifecycle tests passed afterward. Packaged tests now
require an initial image, wait for the generation control to become enabled,
use the direct Save button and require the success message, retaining every
archive/media assertion. The stateful dialog unit suite passed 8/8 and the
hardened Mac production-bundle editor loop passed 10/10. Production code was not
changed for this hardening.

Post-hardening Windows CI `51589684162` passed its Windows job: 50 E2E tests
passed (one hardware test skipped) and the repeated packaged suite passed 20/20.
The run's separate typecheck failed on a Playwright environment value; the fix
uses the dependency's existing empty-string fallback for the real helper and
the current ET5/lifecycle suites passed with it. Temporary IPC probes,
fault-injection branches and `[DEBUG-ll-image]` code were removed. The native CI
loop is restored to one pass before final qualification. Exact-head static and
native checks remain required.

After PRs 200 and 199 merged, source `42a04b8` passed main static/unit gates but
Windows CI `51599662267` failed a different E2E cleanup assertion: signal 0 raised
`EPERM`. The retained trace and lifecycle measurements confirm that all 100
typing-route entries and Electron close completed successfully; Bubble shutdown
was also confirmed. The remaining-process assertion now uses a fresh strict OS
census and still rejects surviving or reparented owned PIDs. Its pure regression
suite passed 36/36. The local two-cycle E2E passed; the fifty-cycle local run lacked
the required tiny predictor fixture and failed the unchanged prediction assertion,
not cleanup. Windows CI `51602868201` then passed its complete Windows job:
50 E2E tests, including the fifty-cycle route, and both packaged tests passed.
Only the separate formatting gate failed; its exact hosted patch was applied.
Exact-head required CI remains pending.

The trusted-main runtime run `51599698869` passed Intel in 4m12s, but its ARM job
executed no steps and GitHub reported that no hosted runner was acquired due to
capacity constraints. This is not ARM runtime evidence or a qualified candidate.

PR 201 then passed required CI `51605166461` and merged into `0d8eb25`; its
exact-main CI `51607490172` passed too. The new trusted-main manual runtime run
`51607513186`, attempt 1, succeeded on both native architectures for that app SHA:

- ARM64 artifact `17777347038`, GitHub ZIP SHA-256:
  `79aba91cf4133bdd4ed0889f74dc97e3b22b6bc2a0fc773862854c53c3bb52f3`.
- Intel artifact `17777696367`, GitHub ZIP SHA-256:
  `cb5c49be31fa9425587d342fae9918d4e5c2885dafb3d55d981650b7e2cd7798`.

Build-only signing run `51609686993` used app SHA
`0d8eb2502007182f3ad69f68b1c4ef666d6e293f` and that exact runtime run. The user
approved `release-production`. Intel failed before signing: `usb` 2.17.0 requests
C++14, while locked `node-addon-api` 8.9.2 uses C++17 type traits. ARM executed no
steps because GitHub again could not acquire a hosted runner. No candidate was
produced. The scoped fix sets `CXXFLAGS=-std=c++17` only in the build step, without
patching dependency sources or changing pins. Its contract failed before the
change and all nine candidate contracts passed afterward; native rebuild and
signing with the fix were still unverified at that point.

The next build-only run `51614441535` used tooling `55ab259` and the same app/runtime
inputs. Intel native rebuild, app signing and notarization succeeded. The existing
verification passed for the app and unpacked ZIP, including signatures, stapling,
Gatekeeper and payload equality. The next command, `stapler validate` on the DMG,
failed with exit 65: this pipeline had no separate DMG notarization stage. ARM
again executed no steps because no hosted runner was acquired. No qualified
candidate was uploaded and no updater feed was published.

The correction enables builder's DMG signing and uses its awaited
`artifactBuildCompleted` hook to notarize/staple that container. Stapling changes
DMG bytes, so the hook regenerates its external blockmap and `event.updateInfo`
before the real `artifactCreated` metadata event. App and ZIP are not rewritten.
Tests exercise the pinned builder's actual event emitter, asynchronous ordering,
final SHA-512/size, changed blockmap, unchanged ZIP, invalid inputs and failure
propagation. Candidate/artifact/hook pure suites passed 46/46, including the
strengthened seven-case hook suite. Actual Apple notarization of the corrected DMG
and both complete native candidates were still unverified at that point.

Run `51628907585` then passed the native build and complete app/ZIP/DMG signing,
notarization, stapling, Gatekeeper and payload checks for each selected matrix
architecture. Both jobs stopped at the strict updater-metadata asset-count gate.
The build log confirms that each job also packaged the other architecture:
builder's configured `target.arch` expanded an otherwise architecture-only CLI.
Those extra outputs were rejected; they are not accepted as native evidence or
qualified candidates.

The fix names `dmg zip` explicitly on the builder CLI, preserving one native
architecture per job, and checks the actual `afterPack` architecture before
resource verification or snapshot work. Four regression cases failed before the
fix (both real CLI resolutions included two architectures; the callback accepted
the foreign architecture). All fourteen candidate contracts passed afterward,
using the pinned builder's real option normalizer and target resolver. The exact
two-assets-per-architecture rule remains unchanged. Complete native candidates
with this fix were still unverified at that point. Standard/free runners remain selected.

Pre-signing review found an invalid Python indentation in the candidate DMG
verification block. A contract test now decodes the YAML and parses that exact
heredoc without executing it: RED before the indentation fix, then 8/8 candidate
contracts passed. DMG signature, Gatekeeper, mounted payload and detach checks
remain mandatory. Those pure checks did not claim signing or notarization evidence.

## Frozen signed Bubble upgrade baseline

Run `51646493220`, attempt **1**, succeeded on both standard native runners after
PR 204 merged. App SHA is `0d8eb2502007182f3ad69f68b1c4ef666d6e293f`; tooling SHA
is `3043bdacb7bdc33352c912ecb3d77c60d961dc67`. Both jobs used trusted runtime run
`51607513186`, attempt 1. Intel completed in 16m56s; ARM64 in 11m7s.

Both jobs passed app/ZIP/DMG signature, notarization, stapling, Gatekeeper,
native-resource and unchanged-payload checks, strict updater metadata, packaged
software smoke and the post-smoke source/bundle recheck. This is a signed **4.5.0
test baseline**, not final 4.5.1 qualification, hardware acceptance or publication.
No existing public v4.5.0 asset or tag was changed.

The exact GitHub artifact ZIPs were downloaded by ID and verified offline through
`macos-candidate-input.cjs`: current-attempt origin, API archive length/SHA-256,
canonical provenance, every member's length/hash and native updater metadata.
Run, jobs and artifact origin were re-fetched after both downloads; the pinned
attempt, IDs and archive digests were unchanged. Downloaded applications were
not executed during this offline check.

```text
GitHub artifact ZIP: architecture / artifact ID / bytes / SHA-256
arm64 17801009667 321897365 08ce5198fed660e33f59d8734b7cd81b4e6cda3d7244e5329b8a6f9da90dccd9
x64   17802140613 336462118 6e9bf1396848c7526e4f3136fbf378975ab808fd38505b3796a24d2c674a76ea

Baseline members: name / bytes / SHA-256
linka.looks-4.5.0-mac-arm64.zip 158307538 686efe5290194db3a014288a0a96cb0f07a6f060807c1678ac7c95bac4ff1466
linka.looks-4.5.0-mac-arm64.dmg 164373029 ec952e4e7fe46b82dcc7f560a46db7fb08c133cd0769085ff466ff6a8b460b8a
linka.looks-4.5.0-mac-arm64.dmg.blockmap 173542 77e8236f53d9b3c66900372e0f9455e9e614b4d6200842c508f2c84dddfa0d88
linka.looks-4.5.0-mac-arm64.zip.blockmap 165014 587a88be79c387565800df7472dd664d06621d1bd87e380855930f09dc0e45ef
latest-mac.yml (arm64) 548 19b28528036a6bf006952597438b0aa341818a37fb454c86ab76e04afe6c9923
linka.looks-4.5.0-mac-x64.zip 165546091 6f062df4a9830a284f266eedb5d67147581fb5dbc885caeb7654204fc2d31af0
linka.looks-4.5.0-mac-x64.dmg 171628379 fe2e150a8476315be689fbcd24b1b83a103e969c97de8f53f3a7891359199baf
linka.looks-4.5.0-mac-x64.dmg.blockmap 179960 70cd13e81110e21424b8e5af646c8b2c1d13470547a11ccf43a9322c83a785d2
linka.looks-4.5.0-mac-x64.zip.blockmap 173109 4a8e73661362d20c4cea31b80ba7c06443dd131e7117a1234e7758169ac6ff89
latest-mac.yml (x64) 542 3ace605dd989b2e2bf5d69ed98399809b772e4734be77c4b96d9a5c0ae4e16c8
```

The two metadata files remain architecture-specific baseline evidence, not a
combined public feed. GitHub artifacts expire on 31 December 2026; verified raw
archives, staged members and `verified-baseline.json` were also retained locally
under the session's temporary directory. Do not rebuild or overwrite this baseline
when advancing the application version.

## Upgrade diagnostic: paired signed-baseline PASS

Run `51696852802`, attempt 1, passed on native ARM64 (2m50s) and Intel (4m57s)
with harness `4c7168f45d6d50e0037db52326662c3977bff19c`, app `0d8eb25` and
the unchanged signed candidate run `51646493220`. Both reports passed all nineteen
mandatory checks: genuine handoff, same-path replacement, native packaged IPC,
legacy set/media visibility, no automatic speech, settings/consent preservation,
both calibration files unchanged after handoff and close, and strict cleanup.

The exact evidence API ZIPs and both members were verified locally through the
bounded archive decoder. Receipts match their report hashes, candidate ZIP and
provenance, run/attempt, app SHA and harness SHA. The two artifacts are:

```text
arm64 artifact 17813232614, 1659 bytes
API ZIP SHA-256 5f17767fc49062d79854029d7b67749cb46b84f8fc4d8b54ced9e5675779b5cf
report SHA-256  a06246cb0efd75fe58d1c9b7a6ed058816f6b256c060c1b5dbd800040eac533f
x64 artifact 17813731405, 1666 bytes
API ZIP SHA-256 ac2ac561b4d130f657ef5b58c80a4bbfe1c5680f4a4f1fcba8186f8587759e4b
report SHA-256  9e8ccdaf5e1deb2a9614b35e508ee0054d13621dab51c139fa6cbff2e09cf122
```

This qualifies neither final 4.5.1 bytes nor active-Bubble/interrupted upgrades:
the reports/receipts retain `productionQualified:false` and `hardwareQualified:false`.
The following paragraphs retain the earlier failures and their corrections.

Manual read-only run `51667764887`, attempt 1, was dispatched from trusted main
`3043bdacb7bdc33352c912ecb3d77c60d961dc67` with app SHA `0d8eb25` and exact
candidate run `51646493220`. It exercises the published 3.3.1 to this signed 4.5.0
baseline on fresh native Intel/ARM64 GitHub-hosted Macs.

Both reports failed after confirming the genuine updater sequence: update
available, download, quitAndInstall, old-process exit, exact candidate app.asar
at the same installation path and a relaunched process. The loopback feed served
both metadata and the native ZIP. Neither report reached packaged IPC or
preservation acceptance; `calibration.afterHandoff` was null and cleanup failed.
This does not establish that the calibration files changed or that candidate
startup failed. The fixed generic failure receipt did not identify the failing
operation, so the root cause is not yet confirmed.

The harness now records allowlisted phases, operation kinds, error codes, exit
statuses and signals, with original and cleanup failures kept separate. It never
copies error messages, stacks, command arguments, paths or stdout/stderr into the
receipt. A real failing subprocess and adversarial diagnostic values are covered
by pure tests; smoke/workflow suites passed 28/28. Local execution remains
forbidden, every existing PASS gate remains required, and this instrumentation
does not fix or waive the native failure. A new trusted-main diagnostic against
the same signed bytes is required before extending the Bubble upgrade scenario.

Replay `51671771505`, attempt 1, used main tooling `f72ea90` and the same signed
candidate. Intel again confirmed replacement and relaunch, then recorded
`stop-relaunched / owned-process-cleanup / exitCode:1`; final cleanup reported the
same operation. ARM64 executed no steps because no hosted runner was acquired.

The exact Python cleanup body reproduced `AttributeError: __enter__` locally:
the system's Python 3.9.6 `select.kqueue()` is not a context manager. This fails
before PID registration; no permission bypass or updater change is needed.
Wrapping it in standard-library `contextlib.closing()` preserves the existing
fresh UID/path census, TERM/KILL deadlines, three-wave limit and final empty
census assertion. The native regression uses two exclusively owned Node process
fixtures, waits for explicit readiness, terminates only the selected installation
and verifies that the other process survives and repeated cleanup succeeds.
It failed on the original Python body and passed with the fix. The workflow now
runs that focused native regression before candidate download. A complete
genuine updater PASS with this correction was still required at that point.

Run `51679291463`, attempt 1, then passed the complete Intel diagnostic in 6m18s:
genuine 3.3.1-to-signed-4.5.0 handoff, matching installed app.asar, packaged IPC,
visible legacy set/media, no automatic speech, settings/consent preservation,
both calibration files unchanged after handoff and final close, and cleanup.
The successful artifact is `17805054509`; report SHA-256 is
`81e67be461e06323d2fdd402d1a3cf2076ba55aec2874bc50809dd27e5232a8a`.
Its origin receipt, report digest and exact candidate ZIP/provenance bindings
were also checked locally. `productionQualified` remains false.

ARM64 attempt 1 acquired no runner, with explicit capacity annotations. A
targeted retry (attempt 2) passed the native cleanup regression and confirmed
the same genuine replacement/relaunch, but the first `owned-process-cleanup`
again exited 1. Its final cleanup succeeded. IPC/profile preservation on ARM64
remain pending; this is not an Intel regression or proof of changed data.
A separate isolated signed-ARM Electron RunAsNode probe passed cleanup locally;
it exercised no updater, normal user profile or tracker.

To distinguish the remaining failure, the diagnostic now extracts only a fixed
Python exception name, errno 1..255 and either of two fixed cleanup assertion
labels from the final captured stderr line. Unknown formats/classes and oversized
output add no fields; messages, paths and raw output are never emitted. This
changes diagnostics only, not process cleanup or updater behavior. Another native
replay against the same signed baseline remains required.

Run `51687701343` repeated the Intel PASS. ARM64 again confirmed replacement and
relaunch, failed its first cleanup and passed final cleanup. Its stderr did not
match the text exception filter, so no Python detail was recorded; the remaining
ARM cause is still unknown.

The cleanup subprocess now emits a fixed failure marker through its own
`sys.excepthook`, without traceback, message, arguments or paths. The marker has
only one of nine stages, one of seven categories, bounded errno/return code and
one of two fixed assertion labels. JavaScript rejects unknown markers, malformed
fields, out-of-range numbers and oversized output. The previous traceback-name
parser is removed. Exception propagation, fresh census, ownership checks, signals,
deadlines and success assertions are unchanged.

The native regression exercises the real Python-to-JSON failure path with an
invalid UID before any census or signal. Additional real Python fixtures cover
subprocess failure, OS error and Unicode error, including secret command/message
text that must never appear in emitted output. These native checks run before
candidate download. Another genuine ARM replay is still mandatory; this
diagnostic change does not qualify 4.5.1 or active-Bubble upgrades.

Run `51692138781` finally identified the remaining failure on Intel too:
`python.stage:census / category:UNICODE`. Replacement/relaunch were confirmed
and final cleanup succeeded. ARM64 acquired no runner and executed no steps.
The census used `subprocess.check_output(..., text=True)`, which strictly decodes
OS process data using a text/locale codec. Such output is not guaranteed to be
decodable that way; this is a shared harness bug, not an ARM-only updater defect.

The one-line fix reads bytes and applies `os.fsdecode()`, preserving raw filename
bytes through the filesystem codec's surrogateescape behavior. It does not ignore
or replace bad bytes, accept partial/nonzero `ps` results or relax UID/path checks.
The native regression supplies a real Python byte producer in place of `ps`:
the row contains the selected root followed by `0xff` and `/fixture-node`, which
is a foreign path, not a child of the selected root. Watch and signal operations
are forbidden in that fixture. The original code failed with the same census
`UNICODE` marker; the corrected code returns an empty census without claiming the
foreign PID. A genuine native replay with this fix remains required.

The genuine-upgrade script refuses local or self-hosted execution. ShipIt can
relaunch without test-profile environment variables, so only a fresh native
GitHub-hosted Mac may use its disposable default profile. Disabled V3 telemetry
is seeded before even the discovery launch. Neither baseline nor candidate code
is patched; only the initial baseline installation is copied. Squirrel must
replace it at the same path and preserve the synthetic legacy archive, media,
unknown settings and consent.

The diagnostic also seeds both legacy Tobii calibration files with synthetic
bytes in its exclusively claimed profile. It compares each file's SHA-256 after
the updater handoff and after final application close. The pure regression
rejects changing or deleting either file; the focused upgrade suite passed 15/15.
Real calibration preservation through Squirrel remains unqualified until the
hosted native diagnostic succeeds.

The pinned ARM64 and Intel baseline ZIPs both pass the bounded archive parser.
Pure tests cover unsafe archives, local feed paths/ranges, deadlines and local
execution refusal. This is not a successful GUI or updater run.

Candidate ingestion verifies actual GitHub run/job/artifact origins, the current
attempt, archive digest and every approved file before staging. The diagnostic
workflow repeats that origin check after execution; JSON claims alone do not
qualify a candidate. Its reports always retain `productionQualified:false`.

Publication-v1 remains restricted to releases through 4.5.0. From 4.5.1,
publication-v2 requires a Windows release qualification, one signed native Mac
candidate pair from the same attempt, and all six genuine Mac upgrade scenarios
from one successful run. Reused jobs keep their original producing attempts and
artifact timestamps; separate failed matrices cannot be combined into a PASS.
Candidate archives, report bytes, mandatory checks and API origins are validated
again before sealing. Neither preparation nor the dependency-free writer accepts
legacy 3.3.1 carry-forward for a new release, including a prerelease.

Manual publication supplies `macos_candidate_run_id` and `macos_upgrade_run_id`
alongside the Windows `qualification_run_id`. Windows-only automatic events do
not supply these inputs and cannot publish a new combined release.
The reviewed hardware receipt must also exist in the trusted tooling checkout at
`docs/release-evidence/macos-<version>-hardware.json`, using schema
`linka-macos-hardware-evidence-v1`. It binds the candidate run/attempt, both API
artifact digests, exact native ZIP hashes and the ARM app.asar hash.
Every check in `MAC_HARDWARE_CHECKS` is mandatory by default. The release owner
may explicitly defer only primary-display change/restore: the receipt then uses
`LIMITED_ACCEPTANCE`, keeps those two checks `NOT_TESTED` and includes an
owner-approved, timestamped deferral. No other hardware check can be waived.
The publisher must append “Переключение основного монитора не проверено” to the
public release notes and preserve the original candidate notes as a separate
asset. Cancelled reports themselves remain cancelled; they are not relabelled.
Only bounded JSON evidence names/hashes are recorded, not gaze coordinates,
screenshots, documents or local profile paths. No passing hardware receipt is
created from synthetic test fixtures.

The native Python witness and its regression fixtures share a bounded 30-second
startup budget. The witness still requires exact process ownership and old-ASAR
proof before replacement; its 365-second exit deadline is unchanged. Fake-clock
tests cover readiness after the former five-second limit, missing readiness and
exit failure. This hardens the observed bootstrap boundary; it does not establish
why a particular hosted Intel runner exceeded five seconds.

## Required before publication

- [x] Final integration TGZ and clean production dependency audit, bound to its
      actual bytes; no vulnerability waivers or installed native build chain.
- [ ] Exact-head application CI, including Windows regressions and Mac trust-boundary tests.
- [ ] Native Intel/ARM signed DMG and ZIP, notarization, Gatekeeper, native
      resource architecture and unchanged ZIP payload verification.
- [ ] Genuine 3.3.1-to-final-candidate update preserving legacy sets, media and settings.
- [ ] Include both legacy Tobii calibration files in that preservation check:
      `tobiifree-calibration.bin` and `tobiifree-software-calibration.json` under
      userData. The pinned 3.3.1 ARM ZIP contains Tobii 0.2.16 with these paths;
      the current upgrade diagnostic has not yet qualified their preservation.
- [ ] Update with an active Bubble agent from a signed lower-version test build.
- [ ] Repeat actual ET5 acceptance on the final signed ARM64 application, including
      disconnect/reconnect, focus and click-through checks.
- [ ] Qualify and combine both architecture feeds before exact-byte publication;
      never carry forward 3.3.1 as a new Mac qualification.
- [ ] Public download verification and an exercised rollback procedure.

Intel native CI is not a physical Intel/Tobii test. ET4C, physical Intel gaze,
minimum-OS installation and all monitor arrangements are not claimed as tested.
The existing Mac USB helper targets Eye Tracker 5; no new ET4C driver is included.

## Interrupted-download retry gate

The shared harness now first interrupts every ZIP body (not metadata, HEAD or
one-byte probes) until an explicit retry. The complete declared Content-Length is
retained, only part of the body is sent, and the connection closes. Such responses
are recorded separately, never as completed downloads. This is a deterministic
loopback fixture, not a production feed change.

The old application must log a download failure after availability without
downloaded/handoff events and remain alive with its original app.asar. Only the
test-owned installation is then stopped; signature/version and the full existing
profile/archive/media/consent/calibration checks must still pass. The fixture
resumes normal ZIP delivery and manually starts the same old application again.
Only the entire genuine replacement/UI/preservation path can mark retry success.

`downloadInterrupted`, `baselineSurvivedInterruption` and `retrySucceeded` start
false and become additional mandatory report gates. Ordinary local execution
remains forbidden. Pure stream truncation/resume checks do not qualify the native
interruption/retry path; its first trusted-main execution was still required at
that point.

Run `51702577269`, attempt 1, then passed all **22** Intel checks with harness
`132620a51e5f8bc64196461b1dc8e62ef8b774e0` and the unchanged signed 4.5.0 baseline.
This includes interrupted download, surviving old application/profile and a
successful genuine manual retry. Exact evidence was verified locally:

```text
x64 artifact 17815383144, 1698 bytes
API ZIP SHA-256 c4e8af2a7ef330331ce65d896497a1fc1c515942913e65254460c5a8ad309c30
report SHA-256  53723962961101433bd4c44e659667926a12e08014af506f2fbcc7388d7aed4e
origin SHA-256  0a0962c0774cbf8d6cade13d1185c21d562561616f584d687f0d291702bc9c02
```

The API ZIP, both members, origin/report hashes, candidate/provenance bindings
and both calibration snapshots matched. ARM64 attempt 1 and targeted attempt 2
(job `159834369661`) acquired no runner: runner ID 0, zero steps and explicit
hosted-capacity annotations. Attempt 1 is not a paired PASS. The mandatory ARM
interruption/retry run remains required against final 4.5.1 bytes; no paid runner
was selected.

## Bubble on/off upgrade harness

The upgrade workflow now defines independent fresh native jobs for `legacy`,
`bubble-off` and `bubble-on`. Each runs the full interruption/manual-retry and
existing data/media/consent/calibration checks against the same candidate bytes.
The Bubble scenarios accept only the frozen signed 4.5.0 ZIPs, not arbitrary
lower-version builds or the public Windows v4.5.0 release. Baseline origin,
attempt, artifact ID, API length/digest and ZIP size/hash are pinned; origin is
checked before download and rechecked after PASS.

Bubble preferences are changed through the packaged application's real IPC, not
by replacing its settings file. All four values and the schema-1 file hash must
survive interruption and update. The old standalone agent must survive the old
main process's exit before manual retry. A read-only native kqueue witness,
registered before retry with UID/executable guards, observes that agent's OS exit
and verifies the old app.asar is still installed. A real `UPDATE_PREPARING`
notification and remote control EOF are also required; cleanup cannot stand in
for updater preparation.

Immediately after ShipIt relaunch, **before deliberate test shutdown**, the probe
only connects through the existing production control-channel implementation.
It must find a different session, exactly one installation-owned agent PID,
revision 0, all saved preferences and no remaining resume ticket. Closing the
subsequent inspection main process must again leave its agent alive. Hosted
absence of a tracker is never classified as hardware/gaze/focus acceptance.

The new report checks default to false. V2 origin receipts bind the explicit
scenario, frozen baseline and exact candidate, and reject missing mandatory
checks or changed preference hashes. Focused native fixtures prove the exit
witness accepts an old ASAR and rejects premature replacement without signalling
the watched process. The focused smoke/probe/workflow suites passed 44/44 locally,
including real metadata/receipt program negative controls. These are harness
checks, not a genuine Bubble update or final 4.5.1 qualification. The harness
change left the source version and public artifacts untouched; its hosted CI
result and the subsequent version preparation are recorded below.

## Final source version preparation

PR 211 passed CI `51711524457` at head
`46ec60fffbab50a026964d95596e751a377eea9e`, including fast, unit, Windows and the
required aggregate gate, and merged as `65ba0f51dbc3175fb2bc58458ec944d9ccbf92f9`.
The Bubble on/off harness is therefore available on trusted main; its genuine
final-byte matrix remains unexecuted.

Before the source bump, the complete release/draft inventory and remote tags
were checked again: no v4.5.1 release, draft or tag exists. Public Latest remains
v4.5.0, release ID `492837035`; unrelated old drafts were left untouched.
Only the application version and two root lock versions advance to 4.5.1.
Dependency nodes, frozen signed 4.5.0 baseline and the legacy publication guard
are unchanged. Selected-source release notes explicitly limit Mac USB support
to ET5 and describe Bubble as disabled by default and independent of the main
application, without system input.

The root third-party notices now distinguish the current pinned GPL-licensed
Tobii 0.2.20 package from the historical 0.2.16 archive. A read-only inspection of
the exact signed ARM64 baseline ZIP confirmed eighteen external SDK
corresponding-source files and the in-ASAR package LICENSE, notices and
corresponding-source tree. These include the upstream LICENSE, Zig sources,
build scripts and provenance. No application was launched during that check.
Existing proprietary Tobii notices/owner risk disclosures remain intact; this
is not a new rights grant or independent legal certification.

Exact-source CI/runtime evidence, final Windows/Mac candidate bytes, the complete
native upgrade matrix, hardware/manual acceptance and combined publication are
still required. The source-version commit is not release approval.

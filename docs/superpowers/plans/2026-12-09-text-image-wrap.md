# Text image wrapping implementation plan

> **For agentic workers:** Execute natively in the existing isolated worktree; do not delegate or change unrelated files.

**Goal:** Resolve #129 with an explicit choice between readable wrapping and the single-line behavior retained for #173.

**Architecture:** Keep the existing shared Canvas renderer and measured card aspect ratio. Add an optional layout mode through the existing dialog → storage IPC → generator path; do not change the set format or rewrite existing PNGs.

**Tech Stack:** Vue 3, Vuetify, TypeScript, Electron Canvas, Vitest, Playwright.

**Spec:** Owner request in `request.md` supplied to this session; GitHub issues #129 and #173 and merged PR #174.

## Global Constraints

- Preserve unrelated changes; edits belong to this isolated worktree based on `c332b9940f3ebf11b8db6b79394344089b51be46`.
- No merge, deploy, release, credentials, permanent privileges, or forced push.
- Keep existing callers and single-line behavior compatible.
- Check Windows and macOS separately and report only checks actually performed.
- Use existing dependencies; no format migration.

## Acceptance Matrix

| Mode        | Default                          | Automatic wrapping                                                         | Explicit newlines | Excess text                                                                                    |
| ----------- | -------------------------------- | -------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------- |
| Single line | Existing callers and new dialogs | None                                                                       | Preserve          | Existing fit-to-width behavior and existing error at 1 px                                      |
| Wrap        | User selects                     | At word boundaries; split an overlong word by grapheme only when necessary | Preserve          | Fit largest font; reject below 24 image-layout px rather than silently produce unreadable text |

The proposed 24 px floor is relative to the normalized generated image, not a guarantee of screen font size at every display scale. It must be confirmed before implementation.

- Mode applies only to newly generated images, not existing assets.
- Ordinary and merged cards use the actual measured image-area aspect ratio at generation time.
- Changing a card's geometry later does not rewrite its PNG; regenerate explicitly.
- Retry repeats the text and mode from the failed request.
- No new persistent setting, card metadata, or automatic background regeneration.

## Review Focus

- Russian glyphs and long words must remain inside image padding.
- An opt-in wrapping feature must not undo the accessibility requirement of #173.
- Existing sets, images, audio, titles and merged-cell spans must round-trip unchanged.
- Mode values crossing IPC must be validated before creating the rendering window.
- Failed generation must preserve the previous image and restore UI availability.

### Task 1: Layout mode and production generation

**Files:**

- Modify: `src/common/textImageLayout.ts`
- Modify: `src/common/abstract.ts`
- Modify: `src/frontend/services/card-storage-service.ts`
- Modify: `src/electron/services/card-storage-service.ts`
- Modify: `src/electron/utils/ImageFromText.ts`
- Test: `src/frontend/tests/unit/TextImageLayout.spec.ts`
- Test: `src/frontend/tests/unit/TextImageStorageService.spec.ts`
- Test: `src/electron/tests/unit/image-from-text.spec.ts`

**Interfaces:**

- Export `TextImageMode = "single-line" | "wrap"`.
- Append `mode?: TextImageMode` to storage and generator APIs; default `"single-line"`.
- Append `mode: TextImageMode = "single-line"` to `layoutTextImage(text, width, height, measure, mode)`.
- Preserve the returned `{ fontSize, lines, lineHeight, padding }` contract.

- [ ] Add failing tests: opt-in wrap produces multiple lines and a larger font than single-line for the Russian help phrase; all line widths and total height fit.
- [ ] Add tests for an individual long word, grapheme integrity, explicit paragraphs, square/wide/tall areas, unreadable overflow, and exact legacy defaults.
- [ ] Run focused layout tests and record the failing assertions before implementation.
- [ ] Implement word wrapping within the existing font search, measuring every candidate; use `Intl.Segmenter` for overlong-word fallback. Reject wrapping below the stated floor.
- [ ] Forward the optional mode end-to-end; reject invalid modes at the Electron boundary without weakening existing text/size validation or sandboxing.
- [ ] Run focused layout, IPC and generator tests; expect all pass.

### Task 2: Accessible dialog choice

**Files:**

- Modify: `src/frontend/components/InputDialog.vue`
- Modify: `src/frontend/components/EditorView/CreateFromTextDialog.vue`
- Test: `src/frontend/tests/unit/CreateFromTextDialog.spec.ts`
- Test: `src/frontend/tests/unit/EditorDestructiveActions.spec.ts` if expectations require the additional mode argument

**Interfaces:**

- Add an optional default content slot inside `InputDialog` beneath its existing text field.
- Use it only in `CreateFromTextDialog` for a Vuetify control labeled “Переносить текст”.
- Forward `"wrap"` when enabled, otherwise `"single-line"`.

- [ ] Add failing tests for the default single-line choice, selecting wrap, current card dimensions, failed-request retry retaining mode, disabled UI and unchanged image on error.
- [ ] Implement the slot and switch without duplicating dialog submission/validation logic.
- [ ] Run dialog and editor regression tests; expect all pass.

### Task 3: Platform and compatibility evidence

**Files:**

- Modify: `scripts/ci/text-image-smoke.ts`
- Modify: `tests/e2e/text-images.spec.ts`
- Document: `docs/issue-129-verification.md`
- Modify `.github/workflows/ci.yml` only if existing routing does not run the affected checks.

**Interfaces:**

- Reuse production `createImageFromText(text, size, mode)` and existing smoke/E2E artifact capture.

- [ ] Exercise both modes and capture generated PNGs plus rendered card screenshots for one word, multiple words, a long Russian phrase and a long word, in ordinary and three-cell cards.
- [ ] Assert text pixels remain within padding and verify wrap actually produces multiple lines with larger text than the legacy mode.
- [ ] Preserve round-trip checks for existing images/audio/title/span and reopen the saved set.
- [ ] Review the coherent diff for scope, IPC forwarding, padding and failure behavior before the full gate.
- [ ] Run focused checks locally; run Mac lint/type checks only in the quota-limited Docker container or hosted CI.
- [ ] Run production Electron smoke and visual inspection on macOS; run Windows smoke/E2E in hosted CI and inspect the resulting artifacts separately.
- [ ] Run the full applicable CI gate once; document exact commands, results, platform limits, and screenshots.
- [ ] Recheck open PRs, commit/push the work branch without bypassing hooks, and open one PR with `Closes #129`; do not merge or deploy.

## Verification Prerequisites

- Native worktree creation/listing and GitHub `gh` access succeeded.
- GitHub MCP is unavailable in this session; the user was informed before using existing `gh` authorization.
- Existing checkout dependencies, local Electron launch, Docker quota availability and hosted CI execution have not yet been verified.
- No source changes, tests, builds, commits, pushes or PR creation have been performed at the planning checkpoint.

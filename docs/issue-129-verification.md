# Text images: wrapping and single-line compatibility (#129)

## Behavior

- “Переносить текст” is an explicit opt-in in “Создать из текста”.
- The default remains single-line fitting, as required by #173 and merged PR #174. Existing API calls without a mode retain their previous behavior, including explicit paragraph breaks.
- Wrapping chooses the largest fitting integer font at word boundaries. A word is split by Unicode grapheme only if keeping it intact would require less than 24 px.
- Wrapping never silently shrinks below 24 px in the normalized PNG. If the text cannot fit, generation fails with “Текст не помещается в картинку. Сократите текст.” The existing image remains selected, and the UI is re-enabled.
- The floor is in image pixels, not a guarantee of screen size at every zoom/grid setting. Single-line mode intentionally retains its previous shrinking behavior.
- The existing measured image area, including merged cells and the space reserved for the title, determines the PNG aspect ratio. Changing geometry afterward does not rewrite existing PNGs: explicitly generate the image again.
- No set-format migration, new persisted fields, dependencies, or platform-specific executables. Both current platform paths use the shared sandboxed Electron Canvas renderer; the historical C# path described in #129 is no longer present.

## macOS: performed

Local Node 22.22.2, Electron 43.8.4, native macOS:

| Check                                           | Result                                                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Regression before implementation                | Layout suite: 9 failures, including the Russian help phrase remaining one line                                                  |
| Focused frontend suites                         | 72 passed                                                                                                                       |
| Production generator smoke                      | 48 PNGs passed, both modes, default/square/three-cell aspect ratios; pixel bounds and invalid/overflow input checks             |
| `npm run build`                                 | Passed; existing large-chunk warning                                                                                            |
| `playwright test tests/e2e/text-images.spec.ts` | 4 passed: ordinary and three-cell cards × both modes                                                                            |
| `npm run test:unit`                             | Contributor tests: 2 passed. Frontend: 477 passed, 2 skipped. Electron: 141 passed, 30 skipped, 2 failed                        |
| TypeScript / ESLint / Prettier                  | Passed in shared Docker container `opencode-mac-lint`, limited to 5 CPUs; existing unused `_value` warning in `typingLayout.ts` |

The two full-suite failures are `typingProcess.spec.ts` missing/corrupt-model cases: expected `MODEL_MISSING`/`MODEL_CORRUPT`, received `SPAWN`. The required `predictor-resources/lp-electron` executable does not exist in this local worktree. No predictor code was changed; a baseline rerun was not performed. Hosted CI provisions its synthetic runtime separately.

Actual visual inspection covered one word, multiple words, a long Russian help phrase, a repeated long Russian phrase, and a long word in ordinary and three-cell cards. Text was visible inside the image area without clipping. A comparison with single-line mode confirmed substantially larger text for the help phrase. E2E additionally saves/reopens the set and asserts unchanged legacy image/audio bytes, title, voice, text and merged span.

Selected local screenshots:

| Single-line default                                                 | Opt-in wrap                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------- |
| ![Single-line Russian help phrase](issue-129/macos-single-line.png) | ![Wrapped Russian help phrase](issue-129/macos-wrap.png) |

![Wrapped text in three merged cells](issue-129/macos-three-cells.png)

![Explicit layout choice in the dialog](issue-129/macos-dialog.png)

Full case screenshots and generated PNGs are emitted under `test-results/`.

## Windows: performed in hosted CI

[CI run 48294435858](https://github.com/linkasu/linka.looks-electron/actions/runs/48294435858) passed for code commit `a323e16a52b29ea19e27de8018dc74142446ef6e`:

| Check                                                 | Result                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------ |
| Windows 2022 production generator smoke               | 48 PNGs passed, both modes, pixel bounds and input rejection |
| Windows Electron E2E                                  | All 48 tests passed, including all 4 text-image scenarios    |
| Windows packaged startup/storage/editor E2E           | 2 passed                                                     |
| Hosted unit suites with provisioned predictor runtime | Frontend: 478 passed, 1 skipped. Electron: 173 passed        |
| Fast/static checks and `ci-required`                  | Passed                                                       |

Downloaded and visually inspected the Windows artifact `windows-integration-48294435858-1` (artifact ID `16280351084`), independently of the macOS evidence. The inspected screenshots cover one word, multiple words, the Russian help phrase, repeated long Russian phrases and a long word in ordinary and three-cell cards. Existing single-line behavior and overflow protection are exercised by the same four E2E scenarios.

Platform layouts are not pixel-identical: Windows uses Segoe UI, whereas macOS falls back to Arial; window dimensions and title wrapping also affect the measured image area. For example, the Windows three-cell help phrase fits on one line, while the macOS example uses two. Both fit their actual available area without clipping. A very small card still limits on-screen text size; the PNG minimum is not a screen-pixel minimum.

![Windows wrapped Russian help phrase](issue-129/windows-wrap.png)

![Windows three-cell Russian help phrase](issue-129/windows-three-cells.png)

No manual Windows-stand session, eye-tracker hardware qualification or production deployment was performed. The Windows evidence above is from real Electron on the hosted Windows runner, not from cross-platform mocks.

## Scope and limitations

- Existing PNGs are not regenerated automatically and existing sets are not modified on open.
- Extremely long text can be rejected in wrap mode; it is not truncated.
- Manual Windows hardware qualification, installer installation, signed macOS packaging, merge and deploy were not performed.

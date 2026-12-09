# Handoff: canvas-study-on-main

## What this PR does

- Brings the Canvas Study core plugin (old local branch `feat/canvas-study`, head `67eb52a2`) onto current `main`. The five non-merge commits were cherry-picked in order with no conflicts; the plugin tree matches `feat/canvas-study` exactly before the new work. The owner's checkout and branch were not touched.
- Regenerates `plugins/canvas-study/package-lock.json`. The old lock predated main's SDK peer bump (pi 1.5.2 to 1.7.0) and lacked the `learnharness-plugin-api` link, so `npm run typecheck` failed on main.
- Adds answer-key quarantine (owner decisions A1, B1, C1):
  - `plugins/canvas-study/src/canvas/answer-keys.ts` detects solutions and answer keys by file name, filename, page title, or Canvas folder path. It matches `solution(s)`, `answer key(s)`, `answers`, and a standalone `key`, and skips `key concepts/terms/points/ideas/takeaways` and words like `keyboard`.
  - `syncExamBundle` writes matching files and wiki pages to `<course>/_exams/<slug>/_answer-keys/{Files,Pages}/`. It moves copies an earlier sync left in `Files/` or `Pages/` (including companion `.md`) into the quarantine, and generates companion `.md` inside it.
  - `exam-manifest.json`: `files[]` and `pages[]` entries carry `answerKey`, and `stats.answerKeysQuarantined` holds the count. `SyncExamResult.answerKeysQuarantined` is optional.
  - `EXAM_BRIEF.md` leaves keys out of the study sections and lists them by name only under "Withheld Answer Keys", so the owner can spot false positives. `canvas_sync_exam` file lists leave them out.
  - The agent instructions for prober, teacher and practice gain one line: keys are unreadable on purpose, so don't hunt for copies or ask the learner to paste them.
  - **Core security change:** `src/agent/tools/fs-shared.ts` `isSensitivePath` now refuses any path with an `_answer-keys` segment (any case, Windows trailing dots/spaces). `resolveSourcePath` checks both the resolved and the real path, and walks skip the folder. That covers `..` segments and symlinks in either direction for `read`, `ls`, `find`, `grep`, and the PDF and image readers.

## Tests

- `tests/fs-tools.test.ts`: a new suite for read, ls, find and grep (direct paths, `..` segments, symlinked dirs and files, lookalike names stay readable).
- `plugins/canvas-study/tests/answer-keys.test.ts`: detection positives and negatives, an offline sync with stale copies migrating, and a live sync through a mocked `fetch` (no network).

## Open items

- Needs a second review before merge (core security and advice change).
- Detection uses names only, not file contents. A key with a neutral name (for example `Exam1.pdf`) is not caught. False positives show up in the brief's withheld list.
- Hard links into the quarantine are not detected (the path-based guard can't see them).
- The mock-exam runner that grades with the quarantined files does not exist yet. It should read `exam-manifest.json` entries with `answerKey: true`, outside the learner file tools.

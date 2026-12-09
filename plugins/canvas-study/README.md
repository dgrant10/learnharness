# Canvas Study

A LearnHarness Core plugin for integrating Canvas LMS courses, exam scopes, and study materials into LearnHarness.

## Core plugin and requirements

Enable **Canvas Study** in **Settings → Core plugins**. Its code ships and updates with the app; writable plugin settings live under `<learning data>/core-plugin-data/canvas-study/settings.json`.

`canvas-study` is a reserved Core ID, even when disabled or missing. Do not install a built copy into a Community `plugins/canvas-study/` folder.

## Features

- **Canvas authentication (`~/.config/csu-canvas/config.json`)**: Supports interactive Chrome SSO / Duo login (`login-chrome`) and pasted `Copy as cURL` / Cookie / token configuration (`configure-curl`), using `0600` file permissions and never exposing raw secrets to the frontend or model tools.
- **Exam-scope resolution & selective sync**: Inspects Canvas modules, pages, assignments, quizzes, discussions, announcements, calendar events, and syllabus links to classify **essential** vs **helpful** study materials, skip unrelated files, convert `.pptx`, `.docx`, and `.csv` materials into companion `.md` files, and generate `EXAM_BRIEF.md` + `exam-manifest.json` under the configured archive directory (with offline `_raw/` fallback).
- **Answer-key quarantine**: Files and wiki pages whose name or title (or, for explicit solution words, Canvas folder) looks like a solution or answer key are written to `_exams/<exam>/_answer-keys/` instead of `Files/` or `Pages/`. Matched words, as whole tokens: `solution(s)`, `sol`, `soln`, `solved`, `answer(s)`, `ans`, `answer key(s)`. A bare `key` counts only in a file or page name (never a folder), and only when it ends the name (`Exam 1 Key.pdf`, `HW3-key.pdf`, but not `Public Key.pdf`) or sits next to exam, quiz, test, midterm, final, homework, hw, assignment or practice. `Key Formulas`, `Key Concepts`, `Public Key Cryptography` and `Primary keys` stay study material. Answer-key page bodies are kept out of `_raw/pages_full.json` (they go to `_raw/_answer-keys/pages_full.json`). Every sync also sweeps the course's `Files/`, `Pages/` and `_raw/` for keys left by older syncs and moves them to `<course>/_answer-keys/`. Matching uses names only: a file named `Practice Final.pdf` with answers on its last pages is not caught. Quarantined files are recorded in `exam-manifest.json` with `answerKey: true` (plus `stats.answerKeysQuarantined`) for a later timed mock-exam grader, listed by name only in a "Withheld Answer Keys" section of `EXAM_BRIEF.md`, and omitted from `canvas_sync_exam` file lists. LearnHarness core's learner file tools (`read`, `ls`, `find`, `grep`, PDF and image readers) refuse any path with an `_answer-keys` segment, including through symlinks and `..` segments.
- **Native agent tools & instructions**: Registers instructions and four Pi tools (`canvas_status`, `canvas_list_courses`, `canvas_inspect_course`, `canvas_sync_exam`) for `prober`, `teacher`, and `practice` agents.
- **Workspace view, tool card & study launcher**: Adds a sidebar action and `canvas-study` view for auth status, course/exam browsing, one-click or custom-query exam syncing, inline `EXAM_BRIEF.md` preview, a `canvas_sync_exam` tool progress/summary card, and one-click study session launch (`ctx.app.openSession`).

## Settings & RPC surface

Configured via **Settings → Core plugins → Canvas Study** (defaults in `src/shared/contracts.ts`):

- `baseUrl` (default `https://colostate.instructure.com`)
- `archiveDir` (default `~/Documents/CSU-Canvas-Archive`)
- `includeCompletedTerms` (default `false`)
- `maxFileSizeMb` (default `250`)
- `autoRefreshHours` (default `6`)

Backend RPC handlers: `get-state`, `save-settings`, `login-chrome`, `configure-curl`, `list-courses`, `detect-exams`, `sync-exam`, and `read-brief` (plus `state-changed` and `sync-progress` notifications).

## Development

From the LearnHarness repository root, set up and build all Core plugins:

```sh
npm run plugins:setup
npm run plugins:build-core
```

Or inside `plugins/canvas-study/`:

```sh
npm run sdk
npm ci
npm run typecheck
npm test
npm run build
```

The build writes directly to `dist/`, containing `manifest.json`, `main.js`, `backend.cjs`, `styles.css`, `README.md`, `LICENSE`, and `THIRD-PARTY-LICENSES.txt`.

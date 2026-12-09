# Study Goals E2E fixes (B1-B7)

Branch `dgrant10/study-goals-e2e-fixes`, one PR against fork main. Source: the E2E report (not committed).

## What changed
- **B1** `importFiles` and `importCanvas` hash and measure the bytes before conversion; the PDF converter gets a copy (it detaches what it is given). `upsertSource` no longer overwrites the stored text of an existing source. `store.read()` re-keys a legacy source stored under the empty-file SHA-256 (`bytes: 0`, `textChars > 0`) to the SHA-256 of its stored text and rewrites goal `sourceIds`; it persists on the next write. Caveat: if several PDFs had collapsed into that one record, only the last imported text survives under the first name. Re-import the others.
- **B2** Both import routes return `duplicates: string[]` (same-content files after the first in one request). The intake list dedupes by id and shows "<name>: duplicate skipped". The React key warning is gone with it.
- **B3** Goal card has Edit (title, course, date, time, format, skills, weights) through the existing `PUT /api/study-goals/goals/:id`. An undated goal can be given a date. `ConfirmExam` and the editor share `GoalForm`.
- **B4** Confirm/Save is disabled while weights do not total 100, until the learner clicks "Rescale to 100%" (`renormalizeWeights`: proportional, one decimal, remainder on the largest) or "Keep N%". Editing weights again re-blocks.
- **B5** Each skill row has a Practice button (`launch` with `type: "practice"`). Same-day practice still cannot verify (unchanged rule, covered by a test).
- **B6** The Canvas brief states the due time in the learner's zone and keeps the manifest text: `Due (Canvas): 2026-12-14 10:00 America/Denver (manifest: 2026-12-14T09:00:00-08:00)`. `import-canvas` takes an optional `tz` (the UI sends it; default is the server zone). A `dueAt` with no offset is never converted.
- **B7** Today rows show `title · course · date` (`goalLabel`).
- **Clock** `serverNow()` (`src/server/clock.ts`) reads `LH_NOW` (epoch ms or ISO with offset) only when `NODE_ENV=test`. The Today, launch and skip routes and the service defaults use it.
- **B8** Not fixed: `$` handling is `singleDollarTextMath: true` in the shared markdown/math plugins (chat renderer, streaming, export, content reader). Changing it is not a small, contained change and needs an owner decision (for example require a non-space after `$`, or escape currency).

## Tests
`tests/study-goals-fixes.test.ts`: two different PDFs with a detaching converter, duplicate batch, legacy re-key, renormalise, due-date conversion (unit and Canvas brief), `LH_NOW` gating, and same-day-no-verify then later-day-verify using `LH_NOW`. `study-goals-service.test.ts` now passes a zone to `importCanvas` and expects the new header.

## Checks
Typecheck and lint clean. Full `npm test`: all pass except `claude-code-tool-bridge` "binds 127.0.0.1" (a network timeout to a LAN address in this environment, unrelated to this change).
Isolated re-run (temp `LH_DATA_DIR`, port 3918, Claude CLI provider, profile deleted afterwards): two PDFs listed separately with the duplicate `.md` skipped; weights warning and rescale; confirmed card with Edit and per-skill Practice; Today rows with course and date; edited date saved; Canvas brief shows 10:00 Denver. Screenshots `fix-01` to `fix-05` are in the local `e2e-report/screenshots` (not committed).

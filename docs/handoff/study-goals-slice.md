# Handoff: study-goals-slice

First vertical slice of Study Goals (ACT 301 acceptance fixture). Branch `dgrant10/study-goals-slice`.

## What exists

- **Intake**: PDF/Markdown/text upload (`POST /api/study-goals/import`), and Canvas Study exam folders (`POST /api/study-goals/import-canvas`), which read `exam-manifest.json` (schemaVersion 1), `EXAM_BRIEF.md` and the files and pages it lists, through the file-access policy. DOCX/PPTX are read only through the plugin's companion `.md`; no converter was built here.
- **Answer keys** are never read: manifest entries with `answerKey: true`, or any path with an `_answer-keys` segment (case-insensitive). The current manifest on `feat/canvas-study` has no `answerKey` field yet; it is treated as optional on files and pages.
- **Proposal**: `goalProposer` background role (cheap slot, standard per-role override) via `runSubmitAgent`. Separate from graph extraction. Cached at `data/study-goals/proposals/<key>.json`, with key = sha256(parser version, schema version, sorted source SHA-256s).
- **Confirm screen**: edit the exam name, course, date (optional time, or "No date yet"), part points and skills/weights, with source quotes shown. Confirming the same proposal twice returns the existing goal.
- **Today queue**: one queue across exams, 45 min/day default, 10 min blocks (the last block may shrink to 5). 48h rule first, then weight / max(1, days to deadline); undated goals use weight / 30. Past exams leave Today. Skip snoozes to the next logical day. Pause hides a goal. Missed days need no repair because the queue is recomputed per logical day.
- **Blocks** open one fixed-kind chat (`teach` = absent kind, `practice`) with a learner-visible opening message via the existing opening-prompt hand-over. There is no prompt or routing change.
- **Evidence**: `data/study-goals/evidence.json`, append-only by `attemptId = chatId:problemToolCallId`, captured by a post-settle hook (`chat-handler.ts`, after `persistTurn`), before chat deletion (`chats.ts`) and on every Today read. It survives chat deletion.
- **UI**: `/study-goals` (sidebar entry "Study goals").

## Decisions to keep in mind

- **firstAttempt** (revised after second review): true only when the conclude is the tutor's first reply after the learner's first `practice-thinking` submission on that problem. It is false when the learner sends anything after that submission (another submission or a message), or when an earlier, separate tutor reply with visible text sits between them. Text in the conclude's own reply (the verdict) and tool-only steps do not count. No submission, or a dismissal, is false. Practice has no distinct answer-commit; a stricter signal would need a `conclude` schema change and a second review.
- **Verified**: a clean solve (firstAttempt, outcome `solved`, rung null) on a later logical day than the skill's anchor. The anchor is the latest of the first attempt, every teach block whose chat exists (a re-teach moves it), and every miss (`movedOn`, `surrendered`, `solvedWithHints`, or aided). A re-teach or miss after verification reopens the skill until a clean solve on a later day. Dismissals are neutral. Historical (explicitly mapped) chats count as attempts for priority but never verify; their rows use the goal's zone (deadline zone, else the zone it was confirmed in).
- **Date-only deadline** = 00:00 on the exam day in the goal's zone. Logical days use the 4 a.m. rollover in an explicit IANA zone (`core/study-goals/time.ts`).
- **Crash/resume**: an activity is written as `launching` before the chat is created, then set to `open` with its chat id. A relaunch without an explicit type resumes today's block for that skill. One orphan empty chat is possible if the process dies between chat creation and the second write.
- **Store**: single-process synchronous read-modify-write with atomic replace; it refuses files stamped with a newer version. Linked chat ids (study blocks and historical mappings) are kept in an in-memory per-directory index, invalidated on every goals.json write, so the post-settle hook returns for unlinked chats without disk reads. Each distinct capture failure is logged once.
- **Deletion**: every delete path (single chat, source deletion, folder deletion) captures evidence first; if capture fails the delete is refused with `500 evidence_capture_failed` and the dialog shows the error. Nothing is touched.
- **Answer keys**: the server also checks each file's real path for `_answer-keys` (symlinks), and `answerKey: "true"` (string) counts as flagged.
- **Plugin SDK**: `RolePins.goalProposer` is optional (`OptionalRolePinRole`), so plugins that build a full `RolePins` literal still type-check. The host always fills it.

## Second review

- `src/core/settings.ts` adds `goalProposer` to `BACKGROUND_MODEL_ROLES` (a plugin SDK type; `docs/plugin-api/settings.md` regenerated). This is a model-routing addition for a new background role only; no conversation agent routing changes.
- `src/server/chat-handler.ts` calls `studyGoalsAfterSettle(chatId)` after `persistTurn`. It reads the settled record and writes only `data/study-goals/`, with no effect on routing, prompts or turn flow, and it never throws.
- The proposer system prompt is new (not a tutor prompt). No tutor prompt was changed.

## Not done / next

- Out of scope: automatic activity switching, readiness, timed mock runner (the 80% target is stored and shown only), DOCX.
- No spaced review of Verified skills yet; they leave Today.
- Teaching chats record no evidence (only Practice `conclude`).
- UI smoke only: `next dev` on an isolated data dir served `/study-goals` (empty state renders, no client errors), `GET /api/study-goals` and `POST /api/study-goals/import` worked. The full proposal → launch flow in the browser needs a configured cheap model and was not exercised.
- When the Canvas plugin lands on main, add an "Use in Study Goals" handoff from its exam view (it already writes the folder this intake reads).

# Practice exams from file (`*.exam.json`)

A practice exam is one JSON file. Import it on **Study goals → Import practice exam**; it attaches to the Study Goal whose course matches `goalMatch`. You take it inside the app, it is graded locally, and the result feeds the goal the same way chat practice does.

- Schema: [practice-exam.schema.json](practice-exam.schema.json). The app validates with `parsePracticeExam` in `src/core/study-goals/practice-exam.ts` (the TypeScript types are there too).
- Working example: [tests/fixtures/practice-exams/sample.exam.json](../tests/fixtures/practice-exams/sample.exam.json).
- Teach can write ACT and FIN exams in this format. Nothing in the app is specific to one course.

## File

| Field | Notes |
| --- | --- |
| `schemaVersion` | `1`. A newer number is refused. |
| `id` | Stable id (letters, digits, `-`, `_`). Importing the same id again replaces the exam and **keeps its attempts**. |
| `goalMatch` | Matches a goal's course (case and punctuation ignored), then its title. `course` is used when `goalMatch` is absent. One active match is needed: several matches prefer active goals, then ask you to pause the extras. |
| `title`, `course` | Display. |
| `timeLimitMinutes` | Optional. A **soft** limit: the countdown goes red and says "over the time limit", but nothing submits itself. |
| `totalPoints` | The score is shown out of this. Item points must add up to it (within 0.5), so rounded per-item points like 3.1429 are fine. |
| `sections` | `[{title, points}]`, optional. Items are assigned to sections in **file order** by cumulative points (a section is full once its points are reached). Set `section` (1-based) on an item to override. |
| `referenceTables` | `[{id, title, columns, rows}]`. Shown on demand with the **Reference** button during the exam. |
| `items` | In the order they are asked. |

## Items

Common fields: `id` (unique), `number` (display label; a string like `"27."` is fine and several items may share one, e.g. the parts of a problem), `type`, `prompt`, `points`, `skill`, optional `explanation`, optional `professorConfirmed` (carried, never affects grading). In `prompt`, `<span class="bl">` shows as `_____` and other tags are stripped.

`skill` is a skill id on the matched Study Goal (`s1`...). Import is refused, with the list, if an id is not on the goal.

| `type` | Extra fields | Correct when |
| --- | --- | --- |
| `multiple_choice` | `options: [{key,text}]`, `answer: key` | the picked key equals `answer` |
| `select_all` | `options`, `answer: [keys]` | the picked set equals `answer` exactly (all-or-nothing, order ignored) |
| `true_false` | `answer: boolean` | the pick equals `answer` |
| `fill_blank` | `acceptedAnswers: [text]` | the typed text equals any accepted answer after lower-casing, turning punctuation runs into one space and trimming (`Slow-Steaming!` = `slow steaming`) |
| `numeric` | `answer`, `tolerance` (default 0), `unit` | the typed number is within `tolerance` of `answer`. `$`, `,`, `%`, spaces, the unit text and `(5)` for -5 are accepted; anything else that is not a number is wrong |

Every item is all-or-nothing: `points` or 0. A blank answer scores 0.

## What grading shows

Score out of `totalPoints`, a per-section and per-skill breakdown, and for each missed question: your answer, the correct answer and the explanation. Every attempt is stored with a timestamp. Retakes are allowed and the history stays (Study goals shows it under the exam; the results page has a History list).

The exam is sent to the screen **without** answers, accepted answers or explanations; they are only returned in a graded attempt.

## How a result moves a Study Goal

An attempt writes one ordinary evidence row per skill it tested, so skill status, the readiness meter, the guided next step, Today and achievements all react through the existing code:

- A skill with **70% or more** of its exam points counts as **one clean solve** (first try, unaided).
- A skill **under 70%** counts as **one miss**: it reopens a Verified skill and moves that skill's anchor to the exam day.
- Verification rules are unchanged: Known (Verified) still needs a clean solve on a **later day** than the skill's anchor, on a problem not seen before. So an exam is strong evidence but never maxes a skill that was not already in progress. A skill first met in the exam shows as Shaky until a clean solve on a later day.
- The exam is one "problem" per skill. Retaking the **same exam** can lower a skill (a miss) but cannot verify one, because the questions are no longer fresh.
- The weakest skills of the latest attempt (lowest score first, under 70%) become the goal's **next step** ("Fix: ...") ahead of other work, and rank first in the Today queue, until a later clean solve of that skill.
- Time spent (capped at the time limit) counts toward the study streak like a rehearsal.

## Storage

`data/study-goals/practice-exams/<goalId>.json` holds the imported exams, the draft in progress and every graded attempt. Evidence rows go to `evidence.json` exactly as chat practice does. There is no schema version bump; an older build ignores the new folder.

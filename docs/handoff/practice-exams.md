# Practice exams inside LearnHarness, counted toward Study Goals

Import an `*.exam.json`, take it in the app, get it graded, and the result updates the matching Study Goal. Generic: MGT 301, ACT 301 and FIN 355 files all import and grade. Format and rules: [docs/practice-exams.md](../practice-exams.md), [schema](../practice-exam.schema.json).

## Where things are

- **Import**: Study goals top bar, **Import practice exam** (pick one or several files). Each attaches to the goal whose course matches `goalMatch`; errors are listed per file.
- **Take**: each goal card gets a "Practice exams from file" panel with Start / Resume / Retake and History. The exam is `/study-goals/practice/<goalId>/<examId>`: one question at a time, number grid, Flag for review, Reference button (tables from the file), soft countdown (never auto-submits), autosave every change (quit and resume keeps answers, flags, position and the clock).
- **Results**: score out of `totalPoints`, per-section and per-skill breakdown, missed items with your answer, the correct answer and the explanation, and what the attempt did to each skill. Attempts are stored with a timestamp; the history stays.

## How exam results feed the goal (weighting)

Through the existing evidence path, not a new score: one `StudyEvidence` row per skill the exam tested.

- Skill at **70%+** of its exam points: one clean solve (first try, unaided), the same as a clean chat-practice solve.
- Skill **under 70%**: one miss. It reopens a Verified skill and moves the anchor to the exam day (same as a miss in chat practice and the Mastery Exam's 70% topic bar).
- Verification is untouched: Known still needs a clean solve on a **later day** on a **fresh** problem. So an exam is strong evidence (it can verify a skill already in progress, or reopen one) but cannot max a skill by itself; a skill first met in the exam shows Shaky until a later clean solve.
- Fingerprint = exam id + skill, so a **retake** of the same exam can lower a skill but cannot verify one (same questions are not fresh).
- **Next step / Today**: the weakest under-70% skills of the latest attempt (lowest first) lead the guided step as "Fix: ..." (new `examWeak`, derived on read, in `guide.ts`) and also rank first in Today (via `rehearsalMisses`, the existing 1.25 factor), until a later clean solve of that skill.
- Readiness, Verified counts, medals and clean-solve badges follow from the evidence with no extra code. Time spent (capped at the time limit) counts toward the streak.

## Schema notes

- The ACT/FIN files differ from the MGT one: `number` can be a string like `"27."` and several items share a number (problem parts). Items keep file order, `number` is only a label (trailing dots trimmed).
- Items have no section field in the files. Sections are assigned in file order by cumulative points (checked against all three files). An optional `section` (1-based) overrides.
- Item points may be rounded (3.1429 x 35); item points must be within 0.5 of `totalPoints`. The score is scaled to `totalPoints`.
- Import refuses a skill id not on the goal, listing the goal's skills.
- Files were not changed. Checked against the three real files on a temp copy of `goals.json`: all import, a perfect answer key scores 200/200, 100/100 and 100/100.

## Data

`data/study-goals/practice-exams/<goalId>.json` (exams, draft, attempts). Evidence rows go to `evidence.json`. No version bump; an older build ignores the new folder (the evidence rows it would still read as ordinary rows).

## Checks

`npm run lint` clean; `npm test` 6336 tests, 0 fail; `tsc --noEmit` has no errors outside `plugins/` (those need `plugins:setup`, not run here). New: `tests/practice-exam-grading.test.ts`, `tests/practice-exam-service.test.ts`. Not tested: no automated browser test; the exam and Study goals screens were opened manually in a dev server on temp data.

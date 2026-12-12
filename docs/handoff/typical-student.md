# "Typical student" comparison

A small encouragement on top of #17. No stored data or schema change.

**All numbers are estimates, not measured data.** Each place that shows one says "estimate" and explains the basis.

## What shows

- **Goal card ring and chat-header ring:** a grey tick at today's pace (the white tick) minus 10 points, held between 40% and 70%. Undated and past goals have no tick. The small goal-list rings have none.
- **Goal card caption:** "grey tick: typical student (estimate)" with an (i). "ahead of a typical student" appears in green only when ready % is above the tick.
- **Chat header:** the same words in the ring's hover text.
- **Mastery Exam results:** "You: N% · typical student: ~70% (estimate)" with an (i), only when the shown score is above 70. The basis is a flat common class average for college finals.

When the learner is behind, nothing negative is shown.

Constants: `TYPICAL_STUDENT` in `src/core/study-goals/readiness.ts`.

## Checks

- `npm run typecheck`, `npm run lint`: clean.
- Full suite (`--test-concurrency=2`): last run 6292 passed, 0 failed, 2 skipped. The two runs before it each had one file-level failure in `tests/render-startup-message.test.tsx` (not study code; passes 15/15 alone). Cause not found.
- Not built or installed.

## Screenshots (made-up data)

![Ahead](typical-student/card-ahead.png)
![Behind](typical-student/card-behind.png)
![Tooltip](typical-student/tooltip.png)
![Chat header](typical-student/chat-header.png)
![Results](typical-student/results.png)

# Guided progression through an exam

Stacked on the readiness meter (PR #14). Each exam card has one **Continue** button, the study chat's header has one next-step button (it replaces "Next block"), and the practice exam is timed. Locks are advice: every topic can still be opened. No schema change.

## Rules (`src/core/study-goals/guide.ts`)

- Continue: finish the topic in progress (teach, then practice), else re-check a passed topic that can become Verified today or a rehearsal miss, else teach the next new topic, else the usual re-check of a Verified topic. Skipped topics stay skipped for the day. It ignores the daily budget.
- Order: confirmed list order, heaviest first within 72 hours of the exam. There are no prerequisite links in the data.
- Teach to practice: 1 correct check question in the teaching chat, or "I'm ready to practice".
- Unlock the next topic: 2 correct, unaided, first-try practice answers on different problems, any day. Verified and the readiness meter are unchanged.
- New topics beyond the current one show a lock and "I want this anyway".
- Today's queue is unchanged apart from quieter buttons. It still skips teaching for multiple-choice topics; Continue does not.

## Practice exam (the former rehearsal)

- Any goal with a multiple-choice part has one, sized from the confirmed question count (25 if none).
- 2 minutes per question. The countdown starts when the questions are first shown and keeps running if the screen is closed. At zero it submits; blanks count wrong. Reopening an expired exam submits it. Typed answers are kept in the browser across a reload.
- Unlocks when Ready, or when every topic has its 2 correct answers. "I want this anyway" starts it before then.
- Within 48 hours with Shaky topics left, the card names a topic to re-check instead.

## Checks

`npm run typecheck`, `npm run lint`, `npm test` and `node scripts/smoke-study-goals.mjs`; results are in the PR. The browser walk-through used made-up data in a temporary `LH_DATA_DIR` with no model, so answers were written to that folder and the exam questions were seeded. A real teaching chat unlocking practice has only unit-test coverage.

- [Exam card](guided-progression/goal-card.png)
- [Teaching chat](guided-progression/chat-teach.png)
- [Practice chat, locked](guided-progression/chat-locked.png)
- [Practice chat, unlocked](guided-progression/chat-unlocked.png)
- [Timed practice exam](guided-progression/practice-exam.png)

# Mastery Exam and achievements on Study Goals

Each exam card now has a **Mastery Exam**, topic medals, "×3 clean" badges and a study streak. No schema change: exam results live in new files and the editable format is an optional field on the goal.

## Rules (`src/core/study-goals/mastery.ts`)

- Format per goal, editable in goal setup (questions, points, minutes each, course rules). Defaults by course code: FIN 355 = 20 True/False (40 pts) + 30 multiple choice (60); MGT 301 = 22 multiple choice (55) + 4 open problems (45); ACT 301 = 25 multiple choice (75) + 3 problems (25); others = 20 multiple choice (70) + 2 open (30). 2 minutes per choice question, 10 per open problem.
- Questions are sized by topic weight, at least 2 per topic, so a very small format grows.
- Unlocks when every topic is Verified. "I want this anyway" starts it before then; the results screen says "taken before Ready".
- Pass: 80% overall and 70% in every topic. Open answers get partial credit and a feedback note; choices are scored locally.
- Fail: topics under 70% count as a miss on that day (Shaky). Continue drills them ("Fix: …") until a clean solve that day, and the usual rule re-verifies them on a later day. A retake is therefore tomorrow at the earliest.
- New questions: the writer is given past statements (practice chats, practice exams, earlier Mastery Exams) and any exact repeat is refused. Rewording is only prevented by the prompt, and statements from deleted chats are matched exactly only.
- Medals: 🥉 any attempt, 🥈 Verified, 🥇 Verified and 70%+ in a passed Mastery Exam. 🎯: 3 clean first-try solves of different problems on 2+ days, per topic.
- Streak: consecutive logical days (4 am rollover) where answered block minutes plus submitted exam minutes reach the current daily budget. Today unfinished does not break it.
- A pass is permanent and the exam is not offered again for that goal.

## Behaviour notes

- If the exam is failed only on the overall score (no topic under 70%), nothing needs fixing and the retake is available at once.
- After a fail the exam is before Ready again, so "I want this anyway" is also offered then.
- A format can only be changed through goal setup; saving the goal discards an unsubmitted exam (its questions stay "seen").
- Mac web UI only; the iPhone API does not expose the Mastery Exam.

## Data

Under `data/study-goals/`: `mastery/<goalId>.json` (every Mastery Exam, plus questions from replaced practice exams) and `exam-time.json`. Goals gain an optional `mastery` field. An older build ignores all three, except that it would not apply exam misses.

## Checks

`npm run typecheck`, `npm run lint`, `npm test` and `node scripts/smoke-study-goals.mjs`; results are in the PR. Screenshots use made-up data in a temporary `LH_DATA_DIR` with a loopback fake model, so no real model has written or graded a Mastery Exam yet. The largest default (FIN 355, 50 questions in one reply) is the one to try first.

- [Goals page when Ready](mastery-achievements/goals-ready.png)
- [Card when Ready](mastery-achievements/card-ready.png)
- [Timed exam](mastery-achievements/exam.png)
- [Failed results](mastery-achievements/results-fail.png)
- [Card after a fail](mastery-achievements/card-after-fail.png)
- [Passed results](mastery-achievements/results-pass.png)
- [Card with the badge](mastery-achievements/card-mastered.png)
- [Chat header](mastery-achievements/chat-header.png)
- [Format editor](mastery-achievements/format-edit.png)

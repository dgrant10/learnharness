# Readiness meter on Study Goals

Each exam on `/study-goals` shows a ring, a plain-words status, days left and a "What you need to know" list. A row of small rings at the top is the goal list. Study block chats show a small meter in the header. There is no new page and no schema change.

## Rules (`src/core/study-goals/readiness.ts`)

- Know it = Verified, Shaky = Learning or Reopened, Not started = New. The app's verification rule is unchanged.
- Percentages are shares of confirmed exam points. Solid green (Know it) is "% ready" and drives the status. Amber is "% in progress".
- Pace is linear by calendar day from the day the goal was first confirmed (`createdAt`) to exam day. Editing a goal does not restart it.
- Ready = 100%. Behind is amber within 15 points of pace, red beyond that or within 48 hours. "need ~N more topics by today" counts the heaviest remaining topics first.
- Undated and past goals have no pace status.
- Shaky order: reopened, then fewest clean solves per attempt, then heaviest.

## Behaviour notes

- The buckets replace the skill path. Clicking a topic now always opens Practice; Teaching blocks start from Today.
- The goals page re-reads every 10 s while visible. The chat header re-reads when a turn ends and every 10 s (`GET /api/study-goals/readiness?chatId=`).
- The card header no longer shows "In N days"; the meter shows days left.
- A topic cannot turn green on the day it is first attempted. Its row says what it still needs.

## Checks

`npm run typecheck`, `npm run lint` and `npm test` pass (run `npm run plugins:setup` first on a fresh checkout). `node scripts/smoke-study-goals.mjs` passes. The screenshots use made-up data in a temporary `LH_DATA_DIR`; the live updates in them were driven by writing evidence to that folder, not by a model.

- [Goal list](readiness-meter/goal-list.png)
- [Exam card after a live update](readiness-meter/goal-page.png)
- [Chat header](readiness-meter/chat-header.png)

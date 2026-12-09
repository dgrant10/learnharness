# Failures stay visible

## Second review needed: `src/server/chat-handler.ts`

Two lines changed, nothing else in that file:

- `settlementErrorText` returns `failureMessage(error) ?? "An error occurred."`
  for non-`TurnPersistenceError` errors.
- the stream `onError` (after the ChatGPT and subscription branches, which keep
  their own handlers) returns `failureMessage(error) ?? "An error occurred."`.

Unclassified errors still read "An error occurred." and are still logged in full
server-side. Please review the classifier regexes in `src/core/failure-messages.ts`
with this file: a false positive turns a real fault into the wrong short message.

## What changed

- `src/core/failure-messages.ts` (new, browser-safe): `classifyFailure` and four
  fixed messages (timeout, rate limit, network, auth). The learner never sees
  provider text, URLs, request ids or key fragments.
- Proposer (`src/server/study-goals.ts`): aborts at 60 s (`PROPOSER_TIMEOUT_MS`,
  injectable via `proposerTimeoutMs`), reports the timeout message (504), and
  maps classified provider errors to `StudyGoalsError` (429, 401, 502).
  `studyGoalsErrorResponse` does the same for every Study Goals route.
  Unclassified errors keep today's behavior (the proposer's own
  "finished without submitting a proposal" message for malformed output).
- Canvas client (`plugins/canvas-study/src/canvas/client.ts`): 30 s per request
  (`requestTimeoutMs`); the whole request for API calls, time to response headers
  for file downloads so a large download can keep streaming. A timeout is a
  `CanvasApiError` with status 504 and does not retry.
- Evidence capture: a failed capture at settle time (`afterSettle`) or on a Today
  read no longer fails the read. The service remembers the chat and Today returns
  `warnings: [EVIDENCE_CAPTURE_WARNING]` until a later read saves it. The warning
  is in memory; after a restart the first Today read retries every linked chat
  anyway.
- Today (`components/study-goals.tsx`): shows warnings, reloads on window focus
  and when the page becomes visible, and once after the learner's 4 a.m.
  rollover (`src/core/study-goals/refresh.ts`, pure and injectable).

## Tests

- `tests/study-goals-failures.test.ts`: fault-injecting fake provider (hang, 429,
  401, malformed output, mid-stream drop) through the real proposer; no secrets in
  messages; capture failure warning and retry; refresh helpers incl. DST.
- `tests/chat-flow.test.ts`: a classified settlement failure shows the fixed
  message, not the raw error.
- `plugins/canvas-study/tests/backend.test.ts`: stalled API call and download time
  out; a caller abort is not a timeout. Plugin tests are not part of root CI;
  run `npm test` inside `plugins/canvas-study`.

## Notes

- `smoke-study-goals.mjs` passes locally on this branch.
- Independent of PRs 1 and 2. If PR 2 lands first, `StudyGoalsDeps.chats` gains
  `listChats`; the failures test builds its own deps and will need that line.

## Second-review fixes

- 403 is its own kind: "The provider refused the request. Check your key and its
  permissions in Settings." A 401 stays "The API key was rejected. Check it in Settings."
- A local save failure is classified first (fs codes such as ENOSPC, EACCES, EBUSY, or
  "could not save" / "failed to write" text) and reads "Couldn't save your work. Try
  again." So a slow or timed-out local write is never shown as a provider timeout.
- Canvas: a body that stalls after the headers maps to the timeout error instead of a
  raw abort. Downloads get an idle watchdog (no bytes for the timeout), so a large
  download that keeps moving is unaffected.

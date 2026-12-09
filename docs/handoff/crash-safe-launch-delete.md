# Crash-safe launch and delete

## Launch adoption

A launch writes its activity (`launching`, no `chatId`) before creating the chat.
If the process died after `createChat`, the empty chat had no recorded id.
`adoptOrphanChats` (`src/server/study-goals.ts`) now links it: same title
(`activityTitle`) and kind, `createdAt >= launchedAt`, zero messages, not linked
to another activity or historical mapping, earliest match wins. It runs when the
service is created (startup), before every `launch`, and in `reconcileAll`
(every Today read). It only lists chats while a launching activity without a
chat exists. Adoption also re-applies the birth stamp (best effort).
`StudyGoalsDeps.chats` gained `listChats()`.

## Delete journal

`src/store/delete-journal.ts` writes `<study-goals dir>/delete-journal/<chatId>.json`
before a delete of a Study Goals-linked chat and removes it once the chat record
is gone. `deleteChatSession`/`deleteIdleChatRecord` (`src/server/chats.ts`)
journal through `journaled()`. `recoverPendingChatDeletions()` runs from
`instrumentation.ts` at startup, rolls forward only (traces for the journaled
mode, jobs, chat record), re-runs evidence capture first, and keeps the entry
for the next start if anything fails. Unlinked chats are not journaled. Evidence
capture is unchanged and idempotent by attemptId.

## Tests

`tests/study-goals-crash-safety.test.ts`: throw after `createChat`, then a new
service returns the same chat id with one chat file; adoption on Today read;
no adoption of a differently titled chat; kill mid-delete leaves the journal and
the next start finishes it; clean deletes leave no journal.

## Notes

- No `chat-handler.ts` change.
- Independent of PR 1; touches `src/server/study-goals.ts` near where item 3 will.

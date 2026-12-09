# Store recovery follow-up

Two small changes to the damaged-store recovery merged in PR 6.

**Damaged copies of shared files are kept on delete.** Deleting a source or
purging a ledger rewrites an aggregate file (`sources.json`, the ledgers). It
still removes every old backup of that file and seeds one clean backup from
the new text. It no longer removes the file's `.corrupt-*` copies: an
unparseable copy cannot be scrubbed reliably and may hold the only copy of
newer data from unrelated sources. Per-record deletes (a chat, a job) still
remove that record's damaged copies, because they hold only that record. The
banner now says damaged copies are never edited and may still hold deleted
content, so the owner can remove them after checking.

**Reset to defaults for `settings.json`.** When `settings.json` is damaged and
no backup exists, every read throws and `PUT /api/settings/*` returns 409. The
banner now shows a *Reset to defaults* button for that file only.
`POST /api/store-damage` with `{ "action": "reset", "file": "settings.json" }`
marks the damage handled, so the missing file reads as unset (defaults) and
writes work again. The damaged copy is kept and still listed. The route
returns 409 for any other file or when nothing needs resetting, and 400 for a
malformed body. A `settings.json` that has a backup is restored automatically
and is never offered for reset: the listing offers Reset only when no valid
backup exists. If the process stopped after quarantine but before the restore
and the Reset request still arrives, the server restores the newest valid
backup first (response `outcome: "restored"`) and only falls back to defaults
(`outcome: "reset"`) when no backup restores. Note that defaults mean file access is
unrestricted again, which is the same as a fresh install.

Tests: `tests/store-damage-followup.test.ts`.

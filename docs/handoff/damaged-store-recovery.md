# Damaged store recovery

This change needs a second data-safety review.

The covered stores quarantine malformed JSON or JSONL beside the original
file as `<name>.corrupt-<timestamp>-<id>`. Readable backups are tried newest
first. The original path stays unavailable when recovery has no usable
backup. The app banner lists the affected relative paths, including after a
restart. A `.restored` marker records completed recovery so a later deliberate
deletion does not bring back the backup.

Chats, Study Goals records, and the graph family keep five daily copies in
`.backups/<filename>/` beside their records. Format snapshots are retained
separately from the daily rotation. Successful atomic replacements sync the
parent directory where Node supports opening it. The SQLite-backed
`.server.lock` uses Node’s built-in SQLite module and holds an exclusive OS
lock for the runtime server. Process exit releases the lock automatically.

`tests/store-damage.test.ts` covers truncation, garbage, backup rotation,
quarantine rename failure, disk-full recovery, directory sync and competing
process startup. In an isolated Next dev profile, boot acquired the lock and
the damage endpoint reported the quarantined settings file.
A second Next production process using the same isolated data directory
exited with status 1 while the owner continued serving requests.

## Second-review fixes (B1-B4)

**Damage policy per store**

| Store | Damaged, backup exists | Damaged, no backup |
| --- | --- | --- |
| chats, jobs, settings, ledgers, `sources.json`, `source-organization.json`, Study Goals goals/evidence/proposals/rehearsals | restored | `StoredDataCorruptError`; damaged copy kept; writes refused |
| `graph/positions.json` (pure layout cache) | restored | reads as no layout; next write replaces it |
| `graph/render-settings.json` (preference) | restored | reads as defaults; next write replaces it |
| `graph/format.json` (version stamp) | restored | reads as unstamped (the lazy v1 rule); re-stamped on next write |

The format stamp is backed up when it is written, so a stamped graph always
has one. In every case the damaged bytes stay as `.corrupt-*` and the banner
names them. There is still no in-app reset for settings damaged before any
backup existed; the file must be repaired by hand.

**Backups.** Settings, jobs, proposals and rehearsals are now backed up before
each write, like chats, ledgers and Study Goals files. Source text (`.md`) and
positions are not backed up as content. `.backups/<name>/` holds `latest`
(last parseable pre-write text, overwritten each write), `<date>` (first
parseable text of the day, never replaced; 5 days kept) and
`before-<date>-v<n>` (one per format upgrade). Text that does not parse is
never stored. Study Goals no longer backs up on read.

**Deletes are real.** Deleting a chat or its jobs removes that record's
`.backups` folder and its `.corrupt-*` copies and restore markers. Deleting
sources and purging ledgers rewrite an aggregate file, so all old backups of
it are dropped and one clean backup is seeded from the new text (its damaged
copies are kept; see store-recovery-followup.md). Evidence is intentionally untouched: it outlives chats by design.
Study Goals has no goal-delete path today; when one is added it must call
`replaceStoredCopies` for `goals.json`.

**Known limits.** A torn JSONL line now quarantines the whole ledger and
restores the pre-append backup (previously the line was skipped). Each ledger
append reads and parses the ledger. The lock covers the Next server only, not
scripts or CLIs, and kernel locks may not work on network or cloud-synced
folders. `findJobByToolCallId` does not see damaged jobs.

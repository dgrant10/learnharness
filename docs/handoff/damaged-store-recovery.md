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

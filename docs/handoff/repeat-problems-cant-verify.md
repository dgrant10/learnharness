# Repeated problems can't verify

Evidence rows now carry a fingerprint of the posed problem statement. A repeat
of a problem can never grant Verified.

- `src/core/study-goals/fingerprint.ts`: `normalizeStatement` (NFKC, lowercase,
  markdown/LaTeX wrapper characters removed, whitespace collapsed; operators and
  digits kept) and `problemFingerprint` (pure 2x cyrb53 hash, 32 hex chars, no
  crypto import because the barrel is browser-safe).
- `evidenceFromPracticeChat` reads `statement` from the practice pose and stamps
  each new row with `evidenceVersion: 2`, `fingerprint`, and
  `skillCheck: "unchecked"` (the skill is the launching block's; the text is never
  checked against it). No change to the practice tool schema or tutor prompts.
- `skillProgress`: a v2 row grants Verified only when it has a fingerprint no
  earlier row for the same goal and skill had (any outcome, historical included).
  A v2 row with no fingerprint is not fresh.
- Legacy rows (no `evidenceVersion`) keep the Verified they already granted. A
  legacy row never counts as the fresh solve once any v2 row precedes it.
- `STUDY_GOALS_SCHEMA_VERSION` 1 -> 2. Older builds refuse the files.

## Notes for review

- Existing evidence is append-only and is not rewritten, so legacy rows stay
  without fingerprints.
- `isCleanSolve` is unchanged; it is still used for `lastCleanLocalDate` and for
  clearing rehearsal misses, which do not check freshness.
- PR 6's pre-upgrade backup is not merged on this branch. Once it lands it must
  cover `goals.json` and `evidence.json` before this schema bump runs; verify
  that before merging this PR if PR 6 is not in yet.
- Test fixtures that posed the same statement for every problem now use a unique
  statement per problem id.

## Tests

`tests/study-goals-evidence.test.ts`, "problem fingerprints": same statement under
a new id does not verify; a different statement on a later day does; a repeat on
a later day still does not; v2 row without fingerprint is not fresh; legacy
Verified is kept; a legacy row after a v2 row is not the fresh solve.

## Pre-upgrade backup (PR 6, now merged)

`src/store/study-goals.ts` already passes `versionOf` for `goals.json` and
`evidence.json`, so PR 6's `before-<date>-v1` snapshot is written before the first
v2 write of each file. `tests/study-goals-upgrade-backup.test.ts` pins this: both
files keep an exact v1 copy, and no second upgrade copy is made at v2.

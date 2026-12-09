# Study Goals for the ACT 301 final

This branch starts from fork main after PR #3 was squash-merged. It targets the December 14 final format of 25 cumulative multiple-choice questions including Excel, plus three Chapter 5 and Chapter 7 problems.

- Date-only exams expire at the midnight ending exam day in the confirmed time zone. Confirmed exam times override that cutoff and feed the 48-hour rule.
- Multiple-choice skills open Practice chats. The opening uses the confirmed exam part and excerpts from included course material. Verified skills get a short Practice re-check two logical days after the last clean solve, with a boost inside 72 hours. A practice miss reopens the skill.
- Opening a block uses zero minutes. The existing settlement and pre-delete hooks reconcile actual learner work. Back to Today and Next block release an unanswered block while preserving its chat.
- The rehearsal generates and freezes a complete question set using the configured cheap model. Multiple choice is scored locally. The optional worked problems are graded together after submission, using the confirmed part points. The server stores keys and results separately from chat and practice evidence. Missed rehearsal items affect priority without granting verification.
- Suspicious direct uploads show a warning and start excluded. The source row has Include and Exclude actions. Excluded material is filtered at proposal and launch time and from rehearsal generation. Canvas retains its answer-key exclusions.

## Checks

The 66 Study Goals tests pass with a fake provider and isolated data. Coverage includes the daylight-saving cutoff, the two-day re-check, answer-based charging, abandonment, rehearsal resume and submission, and removal of excluded source quotes. The browser run uses an isolated profile and a loopback-only synthetic provider.

The browser run used a production build, a temporary `LH_DATA_DIR`, its own port and a loopback-only synthetic provider. It verified that opening Practice used zero minutes, answering charged 10 minutes, Next block opened a fresh chat with both navigation buttons, and Back to Today released the unanswered block. It also verified that all 28 rehearsal items hid verdicts before submission, the score appeared beside the 80% target after submission, and an excluded upload could be included from its source row.

### Browser screenshots

- [Initial queue and exam format](study-goals-exam-ready/today.png)
- [Practice chat opened by Next block](study-goals-exam-ready/practice.png)
- [Five-minute practice re-check](study-goals-exam-ready/recheck.png)
- [Rehearsal before submission](study-goals-exam-ready/rehearsal-before-submit.png)
- [Rehearsal score and verdicts](study-goals-exam-ready/rehearsal-score.png)
- [Excluded upload with Include action](study-goals-exam-ready/source-exclusion.png)

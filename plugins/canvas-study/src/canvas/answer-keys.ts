/**
 * Answer-key quarantine. Synced Canvas files and pages that look like
 * solutions or answer keys are written under `_exams/<slug>/_answer-keys/`
 * instead of the study folders. LearnHarness core's learner file tools refuse
 * any path with a `_answer-keys` segment (src/agent/tools/fs-shared.ts), so
 * prober/teacher/practice agents cannot read them, while a later timed mock
 * runner can still grade with them via exam-manifest.json (`answerKey: true`).
 *
 * Keep this name in sync with ANSWER_KEY_DIR_NAME in core fs-shared.ts.
 */
export const ANSWER_KEY_DIR_NAME = "_answer-keys";

// Word boundaries that also split on `_`, `-`, `.` and digits ("HW3_key.pdf").
const START = "(?:^|[^a-z])";
const END = "(?=[^a-z]|$)";

const ANSWER_KEY_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: new RegExp(`${START}solutions?${END}`, "i"), label: "solution" },
  { pattern: new RegExp(`${START}answer[\\s_.-]*keys?${END}`, "i"), label: "answer key" },
  { pattern: new RegExp(`${START}answers${END}`, "i"), label: "answers" },
  // Bare "key" ("Exam 1 Key.pdf", "HW3-key"), but not study terms like "Key Concepts".
  {
    pattern: new RegExp(`${START}keys?${END}(?![\\s_.-]*(?:concepts?|terms?|points?|ideas?|takeaways?)${END})`, "i"),
    label: "key",
  },
];

export interface AnswerKeyCandidate {
  display_name?: string | null;
  filename?: string | null;
  title?: string | null;
  folderPath?: string | null;
}

/** Returns the matched label ("solution", "answer key", "answers", "key") or null. */
export function answerKeyMatch(candidate: AnswerKeyCandidate): string | null {
  const labels = [candidate.display_name, candidate.filename, candidate.title, candidate.folderPath];
  for (const text of labels) {
    if (!text) continue;
    for (const { pattern, label } of ANSWER_KEY_PATTERNS) {
      if (pattern.test(text)) return label;
    }
  }
  return null;
}

export function isAnswerKey(candidate: AnswerKeyCandidate): boolean {
  return answerKeyMatch(candidate) !== null;
}

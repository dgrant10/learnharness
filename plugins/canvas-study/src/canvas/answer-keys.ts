/**
 * Answer-key quarantine. Synced Canvas files and pages that look like
 * solutions or answer keys are written under an `_answer-keys/` folder
 * (per exam: `_exams/<slug>/_answer-keys/`; course-wide sweeps:
 * `<course>/_answer-keys/`) instead of the study folders. LearnHarness core's
 * learner file tools refuse any path with an `_answer-keys` segment
 * (src/agent/tools/fs-shared.ts), so prober/teacher/practice agents cannot
 * read them, while a later timed mock runner can still grade with them via
 * exam-manifest.json (`answerKey: true`).
 *
 * Matching is by name only (file display name, filename, page title, and for
 * everything except bare "key", the Canvas folder path). A file whose name
 * says nothing (e.g. "Practice Final.pdf" with answers on the last pages) is
 * not caught.
 *
 * Keep this name in sync with ANSWER_KEY_DIR_NAME in core fs-shared.ts.
 */
export const ANSWER_KEY_DIR_NAME = "_answer-keys";

// Word boundaries that also split on `_`, `-`, `.` and digits ("HW3_solutions.pdf").
const START = "(?:^|[^a-z])";
const END = "(?=[^a-z]|$)";

/** Substring patterns that survive concatenation ("Exam2Answers", "quiz2_answerkey"). */
const PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: new RegExp(`${START}solutions?${END}`, "i"), label: "solution" },
  { pattern: new RegExp(`${START}answer[\\s_.-]*keys?${END}`, "i"), label: "answer key" },
  { pattern: new RegExp(`${START}answers${END}`, "i"), label: "answers" },
];

/** Whole-token words (after splitting on separators, digits and camelCase). */
const TOKEN_LABELS = new Map<string, string>([
  ["answer", "answer"],
  ["answers", "answers"],
  ["ans", "answer"],
  ["sol", "solution"],
  ["soln", "solution"],
  ["solns", "solution"],
  ["solution", "solution"],
  ["solutions", "solution"],
  ["solved", "solution"],
]);

/** Assessment words that make a neighbouring bare "key" an answer key. */
const ASSESSMENT_TOKENS = new Set([
  "exam", "exams", "quiz", "quizzes", "test", "tests", "midterm", "midterms", "final", "finals",
  "homework", "hw", "assignment", "assignments", "practice",
]);

/** Words that make a trailing "key" a study topic, not an answer key ("Public Key", "Primary Key"). */
const KEY_TOPIC_PREFIXES = new Set([
  "public", "private", "primary", "foreign", "secret", "symmetric", "asymmetric", "encryption",
  "api", "composite", "candidate", "surrogate", "natural", "sort", "hash", "musical", "major", "minor",
]);

/** Words after "key" that mark a study list ("Midterm Key Concepts", "Key Formulas"). */
const KEY_STUDY_SUFFIXES = new Set([
  "concept", "concepts", "term", "terms", "point", "points", "idea", "ideas", "takeaway", "takeaways",
  "formula", "formulas", "equation", "equations", "vocab", "vocabulary", "date", "dates", "topic", "topics",
]);

const MAX_EXTENSION_STRIPS = 2;

/** Drop up to two short trailing extensions ("HW3-key.pdf.md" -> "HW3-key"). */
function stripExtensions(name: string): string {
  let out = name.trim();
  for (let i = 0; i < MAX_EXTENSION_STRIPS; i++) {
    const next = out.replace(/\.[a-z0-9]{1,5}$/i, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Lowercase tokens split on separators, letter/digit boundaries and camelCase. */
export function nameTokens(name: string): string[] {
  return stripExtensions(name.normalize("NFKC"))
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function bareKeyMatch(name: string): boolean {
  const tokens = nameTokens(name);
  const words = tokens.filter((t) => !/^\d+$/.test(t));
  for (let i = 0; i < words.length; i++) {
    const token = words[i]!;
    if (token !== "key" && token !== "keys") continue;
    const prev = words[i - 1];
    const next = words[i + 1];
    if (next && KEY_STUDY_SUFFIXES.has(next)) continue;
    if ((prev && ASSESSMENT_TOKENS.has(prev)) || (next && ASSESSMENT_TOKENS.has(next))) return true;
    // Singular "key" that ends the name: "Exam 1 Key", "HW3-key", but not "Public Key".
    const isLast = tokens[tokens.length - 1] === token && i === words.length - 1;
    if (token === "key" && isLast && !(prev && KEY_TOPIC_PREFIXES.has(prev))) return true;
  }
  return false;
}

function wordMatch(text: string): string | null {
  for (const { pattern, label } of PATTERNS) {
    if (pattern.test(text)) return label;
  }
  for (const token of nameTokens(text)) {
    const label = TOKEN_LABELS.get(token);
    if (label) return label;
  }
  return null;
}

export interface AnswerKeyCandidate {
  display_name?: string | null;
  filename?: string | null;
  title?: string | null;
  folderPath?: string | null;
}

/** Returns the matched label ("solution", "answer key", "answers", "answer", "key") or null. */
export function answerKeyMatch(candidate: AnswerKeyCandidate): string | null {
  const names = [candidate.display_name, candidate.filename, candidate.title].filter(
    (n): n is string => Boolean(n),
  );
  for (const name of names) {
    const label = wordMatch(name);
    if (label) return label;
    if (bareKeyMatch(name)) return "key";
  }
  // Folder names count for explicit solution words only; a "Public Key Crypto" folder is study material.
  if (candidate.folderPath) {
    for (const segment of candidate.folderPath.split("/")) {
      const label = wordMatch(segment);
      if (label) return label;
    }
  }
  return null;
}

export function isAnswerKey(candidate: AnswerKeyCandidate): boolean {
  return answerKeyMatch(candidate) !== null;
}

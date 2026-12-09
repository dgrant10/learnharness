import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ANSWER_KEY_DIR_NAME, answerKeyMatch, isAnswerKey } from "../src/canvas/answer-keys.ts";
import { CanvasClient } from "../src/canvas/client.ts";
import { syncExamBundle } from "../src/canvas/exam-bundle.ts";

function withheldNames(brief: string): string {
  return brief.split("## Withheld Answer Keys")[1] ?? "";
}

function tempArchive(t: test.TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-keys-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("answerKeyMatch flags solutions, answer keys, answers and bare 'key' names", () => {
  const positives: Array<[string, string]> = [
    ["Midterm Solutions.pdf", "solution"],
    ["HW3_solution.pdf", "solution"],
    ["Practice Final - Solutions.pdf", "solution"],
    ["practice-exam-solutions.docx", "solution"],
    ["Exam 1 Answer Key.pdf", "answer key"],
    ["quiz2_answerkey.pdf", "answer key"],
    ["Answer-Keys.zip", "answer key"],
    ["Chapter 4 Answers.pdf", "answers"],
    ["Exam 1 Key.pdf", "key"],
    ["HW3-key.pdf", "key"],
    ["midterm2key.pdf", "key"],
    ["KEY.pdf", "key"],
    ["Exam 2 Answer.pdf", "answer"],
    ["HW3_sol.pdf", "solution"],
    ["HW3 Soln.pdf", "solution"],
    ["Midterm Sol.pdf", "solution"],
    ["HW_Solved.pdf", "solution"],
    ["Exam1_ans.pdf", "answer"],
    ["Exam2Answers.pdf", "answers"],
    ["AnswerKey.pdf", "answer key"],
    ["Midterm Key v2.pdf", "key"],
    ["Quiz 3 key (rev).pdf", "key"],
    ["Key - Final Exam.pdf", "key"],
    ["practice key.pdf", "key"],
    ["Homework 4 Keys.pdf", "key"],
  ];
  for (const [name, label] of positives) {
    assert.equal(answerKeyMatch({ display_name: name }), label, name);
  }
  assert.equal(answerKeyMatch({ display_name: "Exam 1.pdf", folderPath: "Exams/Solutions" }), "solution");
  assert.equal(answerKeyMatch({ title: "Midterm Review Solutions" }), "solution");
  assert.equal(answerKeyMatch({ filename: "exam_key.pdf", display_name: "Exam.pdf" }), "key");
});

test("answerKeyMatch leaves study terms and lookalike words alone", () => {
  const negatives = [
    "Key Concepts.pdf",
    "key-terms.docx",
    "Key Points Week 3.pptx",
    "Key_Ideas.pdf",
    "Key Takeaways.pdf",
    "Keyboard Shortcuts.pdf",
    "Monkey Patching.pdf",
    "Keynote Lecture.pptx",
    "Key Formulas.pdf",
    "Key Equations.pdf",
    "Key Vocabulary.docx",
    "Key Dates.pdf",
    "Keys to Success.pdf",
    "Public Key Cryptography.pptx",
    "Public Key.pdf",
    "Encryption Keys lecture.pptx",
    "Primary keys in SQL.pdf",
    "Primary keys.pdf",
    "Midterm Key Concepts.pdf",
    "Solar System.pdf",
    "Ansible Intro.pdf",
    "Solving Recurrences.pdf",
    "Midterm Study Guide.pdf",
    "Practice Final.pdf",
  ];
  for (const name of negatives) {
    assert.equal(isAnswerKey({ display_name: name, folderPath: "Lectures" }), false, name);
  }
  assert.equal(isAnswerKey({}), false);
  // Bare "key" in a folder name is never enough; explicit solution words in a folder still are.
  assert.equal(isAnswerKey({ display_name: "Lecture 1.pdf", folderPath: "Week 7 - Public Key Crypto" }), false);
  assert.equal(isAnswerKey({ display_name: "Lecture 1.pdf", folderPath: "Exam Key" }), false);
  assert.equal(isAnswerKey({ display_name: "Exam 1.pdf", folderPath: "Exams/Solved" }), true);
});

/** Offline fixture: a midterm, study files, answer keys left in Files/ by an
 *  earlier sync, and an answer-key wiki page. */
function writeOfflineCourse(archiveDir: string): { courseDir: string; filesDir: string } {
  const courseDir = path.join(archiveDir, "Courses", "Fall 2026 - CS 314 - Software Engineering");
  const rawDir = path.join(courseDir, "_raw");
  const filesDir = path.join(courseDir, "Files");
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(path.join(filesDir, "Exams"), { recursive: true });
  fs.mkdirSync(path.join(courseDir, "Pages"), { recursive: true });
  fs.writeFileSync(
    path.join(rawDir, "course.json"),
    JSON.stringify({ id: 77, name: "Software Engineering", course_code: "CS 314", term: { name: "Fall 2026" } }),
  );
  fs.writeFileSync(
    path.join(rawDir, "assignments.json"),
    JSON.stringify([{ id: 700, name: "Midterm Exam", due_at: "2026-10-18T23:59:00Z", points_possible: 100, description: "Covers Module 1." }]),
  );
  fs.writeFileSync(path.join(rawDir, "folders.json"), JSON.stringify([{ id: 3, name: "Exams", full_name: "course files/Exams" }]));
  fs.writeFileSync(
    path.join(rawDir, "files.json"),
    JSON.stringify([
      { id: 901, display_name: "Midterm Key Concepts.csv", updated_at: "2026-10-05T00:00:00Z" },
      { id: 902, display_name: "Midterm Practice Solutions.csv", updated_at: "2026-10-05T00:00:00Z", folder_id: 3 },
      { id: 903, display_name: "Midterm Answer Key.pdf", updated_at: "2026-10-05T00:00:00Z" },
    ]),
  );
  fs.writeFileSync(
    path.join(rawDir, "pages_full.json"),
    JSON.stringify([
      { url: "midterm-review-solutions", title: "Midterm Review Solutions", body: "<p>Q1: 42</p>", updated_at: "2026-10-06T00:00:00Z" },
      { url: "midterm-review", title: "Midterm Review", body: "<p>Study module 1</p>", updated_at: "2026-10-06T00:00:00Z" },
    ]),
  );
  fs.writeFileSync(path.join(filesDir, "Midterm Key Concepts.csv"), "Topic\nUnit Tests\n");
  fs.writeFileSync(path.join(filesDir, "Exams", "Midterm Practice Solutions.csv"), "Q,A\n1,42\n");
  fs.writeFileSync(path.join(filesDir, "Exams", "Midterm Practice Solutions.csv.md"), "| Q | A |\n");
  fs.writeFileSync(path.join(filesDir, "Midterm Answer Key.pdf"), "%PDF-1.4 answers");
  fs.writeFileSync(path.join(courseDir, "Pages", "Midterm Review Solutions.md"), "# old copy\nQ1: 42\n");
  return { courseDir, filesDir };
}

test("offline sync quarantines answer keys, records answerKey in the manifest, and keeps them out of study output", async (t) => {
  const archiveDir = tempArchive(t);
  const { courseDir, filesDir } = writeOfflineCourse(archiveDir);

  const result = await syncExamBundle(null, { course: "CS 314", examQuery: "Midterm", archiveDir, offline: true });
  const examDir = path.dirname(result.manifestPath);
  const quarantine = path.join(examDir, ANSWER_KEY_DIR_NAME);

  // Old study-folder copies were moved, not left readable.
  assert.equal(fs.existsSync(path.join(filesDir, "Exams", "Midterm Practice Solutions.csv")), false);
  assert.equal(fs.existsSync(path.join(filesDir, "Exams", "Midterm Practice Solutions.csv.md")), false);
  assert.equal(fs.existsSync(path.join(filesDir, "Midterm Answer Key.pdf")), false);
  assert.equal(fs.existsSync(path.join(courseDir, "Pages", "Midterm Review Solutions.md")), false);
  assert.ok(fs.existsSync(path.join(quarantine, "Files", "Exams", "Midterm Practice Solutions.csv")));
  assert.ok(fs.existsSync(path.join(quarantine, "Files", "Exams", "Midterm Practice Solutions.csv.md")));
  assert.ok(fs.existsSync(path.join(quarantine, "Files", "Midterm Answer Key.pdf")));
  // Lookalike study file stays put and still gets its companion Markdown.
  assert.ok(fs.existsSync(path.join(filesDir, "Midterm Key Concepts.csv.md")));

  const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8"));
  const byName = new Map<string, { answerKey: boolean; localPath: string | null }>(
    manifest.files.map((f: { name: string; answerKey: boolean; localPath: string | null }) => [f.name, f]),
  );
  assert.equal(byName.get("Midterm Key Concepts.csv")?.answerKey, false);
  assert.equal(byName.get("Midterm Practice Solutions.csv")?.answerKey, true);
  assert.equal(byName.get("Midterm Answer Key.pdf")?.answerKey, true);
  for (const f of manifest.files.filter((x: { answerKey: boolean }) => x.answerKey)) {
    assert.ok(f.localPath.startsWith(quarantine + path.sep), f.localPath);
  }
  const keyPage = manifest.pages.find((p: { title: string }) => p.title === "Midterm Review Solutions");
  assert.ok(keyPage, "the answer-key wiki page is in scope");
  assert.equal(keyPage.answerKey, true);
  assert.ok(keyPage.localPath.startsWith(quarantine + path.sep));
  assert.ok(fs.existsSync(keyPage.localPath));
  const studyPage = manifest.pages.find((p: { title: string }) => p.title === "Midterm Review");
  assert.equal(studyPage?.answerKey, false);
  assert.match(withheldNames(fs.readFileSync(result.briefPath, "utf8")), /Midterm Review Solutions \(wiki page\)/);
  const keyCount = manifest.files.filter((x: { answerKey: boolean }) => x.answerKey).length + 1;
  assert.equal(manifest.stats.answerKeysQuarantined, keyCount);
  assert.equal(result.answerKeysQuarantined, keyCount);

  // Tool output never points agents at quarantined files.
  assert.ok(result.filePaths.length > 0);
  for (const f of result.filePaths) {
    assert.ok(!f.path.includes(ANSWER_KEY_DIR_NAME), f.path);
    assert.ok(!f.convertedPath?.includes(ANSWER_KEY_DIR_NAME));
  }

  // The brief lists keys by name only, in their own section, never as study files or with paths.
  const brief = fs.readFileSync(result.briefPath, "utf8");
  const [studyPart = "", withheldPart = ""] = brief.split("## Withheld Answer Keys");
  assert.ok(withheldPart, "brief has a withheld section");
  assert.match(withheldPart, /^ \(\d+\)/);
  assert.match(withheldPart, /- Midterm Practice Solutions\.csv/);
  assert.match(withheldPart, /- Midterm Answer Key\.pdf/);
  assert.doesNotMatch(studyPart, /Solutions\.csv|Answer Key\.pdf/);
  assert.doesNotMatch(brief, new RegExp(ANSWER_KEY_DIR_NAME));
  assert.doesNotMatch(brief, /Q1: 42|1,42/);
  assert.match(studyPart, /Midterm Key Concepts\.csv/);
});

test("live sync downloads answer keys straight into the quarantine (mocked Canvas, no network)", async (t) => {
  const archiveDir = tempArchive(t);
  const base = "https://canvas.test";
  const json = (body: unknown) =>
    new Response(`while(1);${JSON.stringify(body)}`, { status: 200, headers: { "content-type": "application/json" } });
  const requested: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (!url.startsWith(base)) throw new Error(`unexpected host: ${url}`);
    if (url.includes("/files/31/download")) return new Response("Q,A\n1,42\n", { status: 200 });
    if (url.includes("/files/32/download")) return new Response("Topic\nRecursion\n", { status: 200 });
    if (/\/api\/v1\/courses\?|\/api\/v1\/courses$/.test(url)) {
      return json([{ id: 55, name: "Algorithms", course_code: "CS 320", term: { name: "Fall 2026" } }]);
    }
    if (url.includes("/courses/55/assignments")) {
      return json([{ id: 88, name: "Exam 1", due_at: "2026-10-01T23:59:00Z", points_possible: 100, description: "Covers Module 1" }]);
    }
    if (url.includes("/courses/55/files")) {
      return json([
        { id: 31, display_name: "Exam 1 Key.csv", size: 9, updated_at: "2026-09-20T00:00:00Z", url: `${base}/files/31/download` },
        { id: 32, display_name: "Exam 1 Review.csv", size: 17, updated_at: "2026-09-20T00:00:00Z", url: `${base}/files/32/download` },
      ]);
    }
    return json([]);
  };
  const client = new CanvasClient({ baseUrl: base, token: "test-token", fetchImpl: mockFetch, retryBaseDelayMs: 1 });

  const result = await syncExamBundle(client, { course: "CS 320", examQuery: "Exam 1", archiveDir });
  assert.equal(result.offlineUsed, false);
  const quarantine = path.join(path.dirname(result.manifestPath), ANSWER_KEY_DIR_NAME);
  const keyPath = path.join(quarantine, "Files", "Exam 1 Key.csv");
  assert.equal(fs.readFileSync(keyPath, "utf8"), "Q,A\n1,42\n");
  assert.ok(fs.existsSync(`${keyPath}.md`), "companion Markdown is generated inside the quarantine");
  assert.equal(fs.existsSync(path.join(result.course.dir, "Files", "Exam 1 Key.csv")), false);
  assert.ok(fs.existsSync(path.join(result.course.dir, "Files", "Exam 1 Review.csv")));
  assert.deepEqual(
    result.filePaths.map((f) => path.basename(f.path)),
    ["Exam 1 Review.csv"],
  );
  assert.equal(result.answerKeysQuarantined, 1);
  assert.ok(requested.every((u) => u.startsWith(base)));
});

/** Recursive text search that skips `_answer-keys` folders, mirroring the core learner grep. */
function grepCourse(dir: string, needle: string): string[] {
  const hits: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === ANSWER_KEY_DIR_NAME) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) hits.push(...grepCourse(full, needle));
    else if (entry.isFile() && fs.readFileSync(full, "utf8").includes(needle)) hits.push(full);
  }
  return hits;
}

test("solution page bodies never land in readable _raw/ files (offline legacy snapshot)", async (t) => {
  const archiveDir = tempArchive(t);
  const { courseDir } = writeOfflineCourse(archiveDir);
  // The legacy fixture keeps the solution body in _raw/pages_full.json and Pages/.
  assert.ok(grepCourse(courseDir, "Q1: 42").length > 0);

  await syncExamBundle(null, { course: "CS 314", examQuery: "Midterm", archiveDir, offline: true });

  assert.deepEqual(grepCourse(courseDir, "Q1: 42"), []);
  const rawPages = JSON.parse(fs.readFileSync(path.join(courseDir, "_raw", "pages_full.json"), "utf8"));
  assert.deepEqual(rawPages.map((p: { title: string }) => p.title), ["Midterm Review"]);
  const keyRaw = JSON.parse(fs.readFileSync(path.join(courseDir, "_raw", ANSWER_KEY_DIR_NAME, "pages_full.json"), "utf8"));
  assert.deepEqual(keyRaw.map((p: { title: string }) => p.title), ["Midterm Review Solutions"]);

  // A second offline sync still resolves the quarantined page from the split snapshot.
  const again = await syncExamBundle(null, { course: "CS 314", examQuery: "Midterm", archiveDir, offline: true });
  const manifest = JSON.parse(fs.readFileSync(again.manifestPath, "utf8"));
  assert.ok(manifest.pages.some((p: { title: string; answerKey: boolean }) => p.title === "Midterm Review Solutions" && p.answerKey));
  assert.deepEqual(grepCourse(courseDir, "Q1: 42"), []);
});

test("live sync writes solution page bodies only under _answer-keys (mocked Canvas, no network)", async (t) => {
  const archiveDir = tempArchive(t);
  const base = "https://canvas.test";
  const json = (body: unknown) =>
    new Response(`while(1);${JSON.stringify(body)}`, { status: 200, headers: { "content-type": "application/json" } });
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (!url.startsWith(base)) throw new Error(`unexpected host: ${url}`);
    if (/\/api\/v1\/courses\?|\/api\/v1\/courses$/.test(url)) {
      return json([{ id: 56, name: "Databases", course_code: "CS 430", term: { name: "Fall 2026" } }]);
    }
    if (url.includes("/courses/56/assignments")) {
      return json([{ id: 90, name: "Midterm", due_at: "2026-10-01T23:59:00Z", points_possible: 100, description: "Covers Module 1" }]);
    }
    if (url.includes("/courses/56/pages/practice-final-solutions")) {
      return json({ url: "practice-final-solutions", title: "Practice Final - Solutions", body: "<p>SECRET-ANSWER-77</p>", updated_at: "2026-09-20T00:00:00Z" });
    }
    if (url.includes("/courses/56/pages/midterm-review")) {
      return json({ url: "midterm-review", title: "Midterm Review", body: "<p>Study joins</p>", updated_at: "2026-09-20T00:00:00Z" });
    }
    if (url.includes("/courses/56/pages")) {
      return json([
        { url: "practice-final-solutions", title: "Practice Final - Solutions", updated_at: "2026-09-20T00:00:00Z" },
        { url: "midterm-review", title: "Midterm Review", updated_at: "2026-09-20T00:00:00Z" },
      ]);
    }
    return json([]);
  };
  const client = new CanvasClient({ baseUrl: base, token: "test-token", fetchImpl: mockFetch, retryBaseDelayMs: 1 });

  const result = await syncExamBundle(client, { course: "CS 430", examQuery: "Midterm", archiveDir });
  assert.equal(result.offlineUsed, false);
  assert.deepEqual(grepCourse(result.course.dir, "SECRET-ANSWER-77"), []);
  const keyRaw = fs.readFileSync(path.join(result.course.dir, "_raw", ANSWER_KEY_DIR_NAME, "pages_full.json"), "utf8");
  assert.match(keyRaw, /SECRET-ANSWER-77/);
  assert.ok(grepCourse(result.course.dir, "Study joins").length > 0, "study pages stay readable");
});

test("sync re-quarantines answer keys from earlier syncs that are outside the current exam scope", async (t) => {
  const archiveDir = tempArchive(t);
  const { courseDir, filesDir } = writeOfflineCourse(archiveDir);
  fs.mkdirSync(path.join(filesDir, "Old"), { recursive: true });
  fs.writeFileSync(path.join(filesDir, "Old", "Quiz 9 Key.pdf"), "%PDF-1.4 old key");
  fs.writeFileSync(path.join(filesDir, "Old", "Public Key Cryptography.pdf"), "%PDF-1.4 lecture");
  fs.writeFileSync(path.join(courseDir, "Pages", "Lab 2 Answers.md"), "# Lab 2 Answers\nA: 7\n");

  const result = await syncExamBundle(null, { course: "CS 314", examQuery: "Midterm", archiveDir, offline: true });

  const courseQuarantine = path.join(courseDir, ANSWER_KEY_DIR_NAME);
  assert.equal(fs.existsSync(path.join(filesDir, "Old", "Quiz 9 Key.pdf")), false);
  assert.ok(fs.existsSync(path.join(courseQuarantine, "Files", "Old", "Quiz 9 Key.pdf")));
  assert.ok(fs.existsSync(path.join(filesDir, "Old", "Public Key Cryptography.pdf")), "study material stays");
  assert.equal(fs.existsSync(path.join(courseDir, "Pages", "Lab 2 Answers.md")), false);
  assert.ok(fs.existsSync(path.join(courseQuarantine, "Pages", "Lab 2 Answers.md")));
  const withheld = withheldNames(fs.readFileSync(result.briefPath, "utf8"));
  assert.match(withheld, /Quiz 9 Key\.pdf \(moved out of study folders/);
  assert.match(withheld, /Lab 2 Answers \(wiki page\) \(moved out of study folders/);
  const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8"));
  assert.equal(manifest.stats.answerKeysSweptFromStudyFolders, 2);
});

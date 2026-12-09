import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectCourseExams,
  extractExplicitScopeReferences,
  resolveExamScope,
  type CourseBundle,
} from "../src/canvas/exam-scope.ts";
import { extractCanvasReferences } from "../src/canvas/html-links.ts";

test("extractCanvasReferences extracts file IDs and page slugs scoped to course", () => {
  const html = `
    <p>See <a href="https://colostate.instructure.com/courses/42/files/101/download?wrap=1">Slides</a></p>
    <a data-api-endpoint="https://colostate.instructure.com/api/v1/courses/42/files/205" href="#">Notes</a>
    <a data-api-endpoint="https://colostate.instructure.com/api/v1/files/309" href="#">Direct File</a>
    <a href="/courses/99/files/999">Other Course File</a>
    <a href="/courses/42/pages/exam-2-study%20guide">Study Page</a>
    <a href="/courses/42/pages/exam-2-study%20guide/edit">Edit Link Ignored</a>
  `;

  const refs = extractCanvasReferences(html, 42);
  assert.deepEqual(refs.fileIds, [101, 205, 309]);
  assert.deepEqual(refs.pageSlugs, ["exam-2-study guide"]);
});

test("extractExplicitScopeReferences expands ranges and honors exclusion clauses", () => {
  const text =
    "Exam 2 covers Modules 3-5, Lectures 9 to 11, and Ch. 6, 7. It does not cover Module 4 or Chapter 7.";
  const refs = extractExplicitScopeReferences(text);

  assert.deepEqual(refs.modules, [3, 5]);
  assert.deepEqual(refs.lectures, [9, 10, 11]);
  assert.deepEqual(refs.chapters, [6]);
  assert.deepEqual(refs.excluded.modules, [4]);
  assert.deepEqual(refs.excluded.chapters, [7]);
  assert.equal(refs.excluded.clauses.length, 1);
});

test("detectCourseExams deduplicates across sources, ignores prep items, and computes date windows", () => {
  const bundle: CourseBundle = {
    course: {
      id: 10,
      name: "Algorithms",
      course_code: "CS 320",
      syllabus_body: `
        <ul>
          <li>Midterm 1 - 2026-09-25</li>
          <li>Midterm 2 - 2026-10-30</li>
          <li>Midterm 2 Review - 2026-10-28</li>
          <li>Final Exam (Cumulative) - 2026-12-14</li>
        </ul>
      `,
    },
    assignments: [
      { id: 1, name: "Midterm 1", due_at: "2026-09-25T23:59:00Z", points_possible: 100 },
      { id: 2, name: "Midterm 1 Practice Guide", due_at: "2026-09-23T23:59:00Z", points_possible: 0 },
      { id: 3, name: "Final Project Paper", due_at: "2026-12-10T23:59:00Z", points_possible: 100 },
    ],
    quizzes: [
      { id: 20, title: "Midterm 2", due_at: "2026-10-30T17:00:00Z", points_possible: 120 },
    ],
    calendarEvents: [
      { id: 30, title: "Final Exam", start_at: "2026-12-14T15:00:00Z" },
    ],
  };

  const exams = detectCourseExams(bundle);
  assert.equal(exams.length, 3);
  assert.deepEqual(
    exams.map((e) => e.title),
    ["Midterm 1", "Midterm 2", "Final Exam"],
  );

  assert.equal(exams[0]!.windowStart, null);
  assert.equal(exams[0]!.windowEnd, "2026-09-25T23:59:00Z");
  assert.equal(exams[0]!.isCumulative, false);

  assert.equal(exams[1]!.windowStart, "2026-09-25T23:59:00Z");
  assert.equal(exams[1]!.windowEnd, "2026-10-30T17:00:00Z");
  assert.equal(exams[1]!.isCumulative, false);

  assert.equal(exams[2]!.windowStart, null);
  assert.equal(exams[2]!.windowEnd, "2026-12-14T15:00:00Z");
  assert.equal(exams[2]!.isCumulative, true);
});

test("resolveExamScope ranks inline/study/explicit files as essential, window files as helpful, and excludes other exams", () => {
  const bundle: CourseBundle = {
    course: { id: 100, name: "Operating Systems", course_code: "CS 370" },
    assignments: [
      { id: 1, name: "Exam 1", due_at: "2026-09-20T23:59:00Z", points_possible: 100 },
      {
        id: 2,
        name: "Exam 2",
        due_at: "2026-10-25T23:59:00Z",
        points_possible: 100,
        description:
          '<p>Covers Module 3 and Module 4. Does not cover Module 5. See <a href="/courses/100/files/501">Formula Sheet</a>.</p>',
      },
      { id: 3, name: "Lab 4", due_at: "2026-10-12T23:59:00Z", points_possible: 50 },
    ],
    announcements: [
      {
        id: 11,
        title: "Exam 1 Info",
        posted_at: "2026-09-18T12:00:00Z",
        message: "Bring a pencil for Exam 1.",
      },
      {
        id: 12,
        title: "Exam 2 Scope",
        posted_at: "2026-10-20T12:00:00Z",
        message: '<p>Check <a href="/courses/100/pages/exam-2-topics">topics page</a>.</p>',
      },
    ],
    modules: [
      {
        id: 201,
        name: "Module 3: Scheduling",
        position: 3,
        items: [{ id: 1, type: "File", content_id: 502, title: "Scheduling Slides" }],
      },
      {
        id: 202,
        name: "Module 5: File Systems",
        position: 5,
        items: [{ id: 2, type: "File", content_id: 505, title: "FS Slides" }],
      },
    ],
    pages: [
      {
        page_id: 301,
        url: "exam-2-topics",
        title: "Exam 2 Topics",
        body: '<p>Extra reading: <a href="/courses/100/files/503">Memory Notes</a></p>',
      },
    ],
    folders: [{ id: 1, name: "Lectures", full_name: "course files/Lectures" }],
    files: [
      { id: 501, display_name: "formula.pdf", updated_at: "2026-09-01T00:00:00Z" },
      { id: 502, display_name: "scheduling.pptx", folder_id: 1, updated_at: "2026-10-05T00:00:00Z" },
      { id: 503, display_name: "memory.docx", folder_id: 1, updated_at: "2026-10-06T00:00:00Z" },
      { id: 504, display_name: "midterm_review_guide.pdf", updated_at: "2026-10-22T00:00:00Z" },
      { id: 505, display_name: "Module 5 File Systems.pdf", updated_at: "2026-10-20T00:00:00Z" },
      { id: 506, display_name: "Exam 1 Solutions.pdf", updated_at: "2026-09-22T00:00:00Z" },
      { id: 507, display_name: "worksheet.csv", updated_at: "2026-10-10T00:00:00Z" },
    ],
  };

  const res = resolveExamScope(bundle, "Exam 2");
  assert.equal(res.exam.title, "Exam 2");
  assert.deepEqual(
    res.matchedModules.map((m) => m.name),
    ["Module 3: Scheduling"],
  );
  assert.equal(res.matchedModules[0]!.confidence, "high");

  const essentialIds = res.files.filter((f) => f.rank === "essential").map((f) => f.id);
  const helpfulIds = res.files.filter((f) => f.rank === "helpful").map((f) => f.id);

  assert.ok(essentialIds.includes(501), "inline file 501 should be essential");
  assert.ok(essentialIds.includes(502), "module file 502 should be essential");
  assert.ok(essentialIds.includes(503), "page-linked file 503 should be essential");
  assert.ok(essentialIds.includes(504), "study guide 504 should be essential");
  assert.deepEqual(helpfulIds, [507]);

  const excludedNames = res.exclusions.map((e) => e.name);
  assert.ok(excludedNames.some((n) => n.includes("Module 5")));
  assert.ok(excludedNames.some((n) => n.includes("Exam 1 Solutions")));
});

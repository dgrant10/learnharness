/** Practice exam files: parsing, per-type grading, sections, and the evidence rows an attempt leaves. Pure. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
	gradeExam, normalizeBlank, parseNumber, parsePracticeExam, plainText, publicExam, sectionIndexes, skillEvidence, skillOutcome, weakSkills,
	skillProgress, zonedEpoch,
} from "../src/core/study-goals/index.ts";
import type { PracticeExam } from "../src/core/study-goals/index.ts";

const raw = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "practice-exams", "sample.exam.json"), "utf8"));
const exam = (): PracticeExam => {
	const parsed = parsePracticeExam(structuredClone(raw));
	assert.ok(parsed.exam, parsed.errors?.join("; "));
	return parsed.exam;
};
const ALL_RIGHT = { q1: "b", q2: ["a", "c"], q3: true, q4: "Slow steaming", q5: "a", q6: "b", "p7-1": "100", "p7-2": "12.5", p8: "3279.04" };
const earned = (answers: Record<string, string | string[] | boolean>) => gradeExam(exam(), answers).earned;

describe("grading rules", () => {
	it("scores a perfect attempt out of totalPoints", () => {
		const grade = gradeExam(exam(), ALL_RIGHT);
		assert.deepEqual([grade.earned, grade.total, grade.fraction], [100, 100, 1]);
		assert.ok(grade.items.every((i) => i.correct && i.answered));
	});

	it("multiple choice: key match ignores case and spaces; blank and wrong score 0", () => {
		assert.equal(earned({ q1: " B " }), 10);
		assert.equal(earned({ q1: "c" }), 0);
		assert.equal(earned({}), 0);
	});

	it("select all is all-or-nothing and order-free", () => {
		assert.equal(earned({ q2: ["c", "a"] }), 10);
		assert.equal(earned({ q2: ["a"] }), 0);
		assert.equal(earned({ q2: ["a", "c", "b"] }), 0);
		assert.equal(earned({ q2: [] }), 0);
	});

	it("true/false needs an actual boolean", () => {
		assert.equal(earned({ q3: true }), 10);
		assert.equal(earned({ q3: false }), 0);
		assert.equal(earned({ q3: "true" as unknown as boolean }), 0);
	});

	it("fill in the blank: case, punctuation and spacing collapse before matching", () => {
		for (const typed of ["slow steaming", "Slow  Steaming!", "  SLOW-STEAMING. ", "slow_steaming"]) assert.equal(earned({ q4: typed }), 10, typed);
		for (const typed of ["slowsteaming", "slow", "", "   ", "!!!"]) assert.equal(earned({ q4: typed }), 0, typed);
		assert.equal(normalizeBlank("  Hello,   World! "), "hello world");
	});

	it("numeric: within tolerance either way, with $ , % and the unit tolerated", () => {
		assert.equal(earned({ "p7-1": "100.4" }), 10);
		assert.equal(earned({ "p7-1": "$99.5" }), 10);
		assert.equal(earned({ "p7-1": "100.6" }), 0);
		assert.equal(earned({ "p8": "$3,279.04" }), 20);
		assert.equal(earned({ "p8": "3280.04" }), 20, "exactly at the tolerance edge");
		assert.equal(earned({ "p8": "3280.05" }), 0);
		assert.equal(earned({ "p8": "3279.04 $" }), 20);
		assert.equal(earned({ "p8": "abc" }), 0);
		assert.equal(earned({ "p7-2": "12.51" }), 10, "tolerance 0.01");
		assert.equal(earned({ "p7-2": "12.52" }), 0);
		assert.equal(parseNumber("(5)"), -5);
		assert.equal(parseNumber("12%"), 12);
		assert.equal(parseNumber("1,2,3"), 123);
		assert.equal(parseNumber("1e5"), null);
		assert.equal(parseNumber(""), null);
	});

	it("an item with no tolerance must match exactly", () => {
		const e = exam();
		const item = e.items.find((i) => i.id === "p8")!;
		assert.ok(item.type === "numeric");
		delete item.tolerance;
		assert.equal(gradeExam(e, { p8: "3279.04" }).earned, 20);
		assert.equal(gradeExam(e, { p8: "3279.05" }).earned, 0);
	});

	it("breaks the score down by section and by skill", () => {
		const grade = gradeExam(exam(), { q1: "b", q2: ["a", "c"], p8: "3279" });
		assert.deepEqual(grade.sections.map((s) => [s.title, s.earned, s.points]), [["Part 1: Concepts", 20, 60], ["Part 2: Quantitative", 20, 40]]);
		const byId = Object.fromEntries(grade.skills.map((s) => [s.skillId, [s.earned, s.points]]));
		assert.deepEqual(byId, { s1: [20, 30], s2: [0, 30], s3: [20, 40] });
	});

	it("reports what you typed, the correct answer and the explanation for review", () => {
		const grade = gradeExam(exam(), { q1: "c", q4: "fast" });
		const q1 = grade.items.find((i) => i.id === "q1")!;
		assert.deepEqual([q1.given, q1.expected, q1.explanation], ["c. third", "b. second", "b is the second letter."]);
		const q4 = grade.items.find((i) => i.id === "q4")!;
		assert.deepEqual([q4.prompt, q4.expected], ["Ships that reduce speed use _____ to save fuel.", "slow steaming / slow-steaming"]);
		const blank = grade.items.find((i) => i.id === "q5")!;
		assert.deepEqual([blank.answered, blank.given], [false, ""]);
		assert.equal(grade.items.find((i) => i.id === "p8")!.expected, "$3279.04 (±1)");
	});

	it("scales the score to totalPoints when per-item points are rounded", () => {
		const e = exam();
		e.totalPoints = 100;
		for (const item of e.items) item.points = 100 / 9 + 0.0001;
		assert.equal(gradeExam(e, ALL_RIGHT).earned, 100);
	});
});

describe("sections", () => {
	it("assign by cumulative points in file order when items carry no section", () => {
		const e = exam();
		const idx = sectionIndexes(e);
		assert.deepEqual(e.items.map((i) => idx.get(i.id)), [0, 0, 0, 0, 0, 0, 1, 1, 1]);
	});

	it("tolerate rounded per-item points", () => {
		const e = exam();
		e.sections = [{ title: "A", points: 110 }, { title: "B", points: 90 }];
		e.items = Array.from({ length: 51 }, (_, i) => ({ id: `i${i}`, number: String(i + 1), type: "true_false" as const, prompt: "x", points: i < 35 ? 3.1429 : 90 / 16, skill: "s1", answer: true }));
		const idx = sectionIndexes(e);
		assert.equal(e.items.filter((i) => idx.get(i.id) === 0).length, 35);
	});

	it("an explicit item.section wins", () => {
		const e = exam();
		e.items[0]!.section = 2;
		assert.equal(sectionIndexes(e).get("q1"), 1);
	});

	it("an exam with no sections is one section", () => {
		const e = exam();
		e.sections = [];
		assert.deepEqual(gradeExam(e, ALL_RIGHT).sections.map((s) => [s.title, s.earned]), [["All questions", 100]]);
	});
});

describe("parsePracticeExam", () => {
	const bad = (mutate: (r: Record<string, any>) => void) => {
		const copy = structuredClone(raw);
		mutate(copy);
		const parsed = parsePracticeExam(copy);
		assert.ok(parsed.errors, "expected errors");
		return parsed.errors.join(" | ");
	};

	it("reads the sample, keeps file order, and normalizes numbers like \"7.\"", () => {
		const e = exam();
		assert.deepEqual(e.items.map((i) => i.number), ["1", "2", "3", "4", "5", "6", "7", "7", "8"]);
		assert.equal(e.referenceTables[0]!.rows[0]![1], 34.4);
	});

	it("collects every problem in one pass", () => {
		const errors = bad((r) => {
			r.items[0].answer = "z";
			r.items[2].answer = "yes";
			r.items[3].acceptedAnswers = [];
			r.items[6].answer = "100";
			r.items[7].id = "q1";
			r.items.push({ id: "x", type: "essay", prompt: "p", points: 1, skill: "s1" });
		});
		for (const part of ["item q1: answer must be one option key", "item q3: answer must be true or false", "item q4: acceptedAnswers", "item p7-1: answer must be a number", "duplicate id", 'unknown type "essay"']) {
			assert.ok(errors.includes(part), `${part} in ${errors}`);
		}
	});

	it("rejects missing basics, a newer schema, and points that do not add up", () => {
		assert.match(bad((r) => { delete r.id; }), /id must be/);
		assert.match(bad((r) => { r.id = "has space"; }), /id must be/);
		assert.match(bad((r) => { delete r.title; }), /title is required/);
		assert.match(bad((r) => { delete r.goalMatch; delete r.course; }), /goalMatch/);
		assert.match(bad((r) => { r.schemaVersion = 2; }), /newer than this app/);
		assert.match(bad((r) => { r.totalPoints = 200; }), /add up to 100 but totalPoints is 200/);
		assert.match(bad((r) => { r.items = []; }), /non-empty/);
		assert.match(bad((r) => { r.items[0].options = [{ key: "a", text: "only" }]; }), /options need/);
		assert.match(bad((r) => { r.items[0].skill = ""; }), /needs a skill/);
		assert.match(bad((r) => { r.items[0].section = 3; }), /section must be/);
		assert.deepEqual(parsePracticeExam("nope").errors, ["The file is not a JSON object."]);
	});

	it("goalMatch falls back to course", () => {
		const copy = structuredClone(raw);
		delete copy.goalMatch;
		assert.equal(parsePracticeExam(copy).exam?.goalMatch, "SCM 100");
	});
});

describe("display text", () => {
	it("turns a blank marker into ____, drops other tags and decodes common entities", () => {
		assert.equal(plainText('Fill <span class="bl"> in &amp; <b>bold</b> a &lt; b'), "Fill _____ in & bold a < b");
		assert.equal(plainText("3 < 5 and 7 > 2"), "3 < 5 and 7 > 2");
	});

	it("the exam sent before submitting carries no answers, accepted answers or explanations", () => {
		const text = JSON.stringify(publicExam(exam()));
		for (const secret of ["acceptedAnswers", "explanation", "slow steaming", "professorConfirmed", '"answer"']) assert.ok(!text.includes(secret), secret);
		assert.ok(text.includes("rates"), "reference tables are shown");
	});
});

describe("evidence from an attempt", () => {
	const TZ = "America/Denver";
	const rows = (answers: Record<string, string | string[] | boolean>, attemptId = "a1", examId = "sample-scm-final") => skillEvidence({
		examId, attemptId, goalId: "g", grade: gradeExam(exam(), answers), submittedAt: zonedEpoch("2026-12-14", "10:00", TZ), tz: TZ, dayStartHour: 4,
	});

	it("writes one row per tested skill: 70%+ is a clean solve, below is a miss", () => {
		// s1 30/30 (100%), s2 20/30 (67%), s3 30/40 (75%)
		const got = rows({ q1: "b", q2: ["a", "c"], "p7-1": "100", q3: true, q4: "slow steaming", q5: "a", q6: "b" });
		const by = Object.fromEntries(got.map((r) => [r.skillId, r.outcome]));
		assert.deepEqual(by, { s1: "solved", s2: "movedOn", s3: "movedOn" });
		assert.ok(got.every((r) => r.firstAttempt && !r.aided && r.activityType === "practice" && r.goalId === "g" && r.localDate === "2026-12-14"));
		assert.equal(skillOutcome({ earned: 70, points: 100 }), "clean");
		assert.equal(skillOutcome({ earned: 69.9, points: 100 }), "miss");
		assert.equal(skillOutcome({ earned: 0, points: 0 }), "miss");
	});

	it("ranks weak skills weakest first", () => {
		const grade = gradeExam(exam(), { q1: "b", q2: ["a", "c"], "p7-1": "100", q3: true, q4: "slow steaming", "p7-2": "12.5", q5: "a" });
		// s1 100%, s2 100%, s3 10/40 = 25%
		assert.deepEqual(weakSkills(grade), ["s3"]);
		const worse = gradeExam(exam(), { q1: "b", q3: true, q5: "a", "p8": "3279" });
		assert.deepEqual(weakSkills(worse), ["s1", "s2"].sort((a, b) => worse.skills.find((s) => s.skillId === a)!.earned / 30 - worse.skills.find((s) => s.skillId === b)!.earned / 30));
	});

	it("a retake is the same problem: row ids differ, fingerprints per skill do not", () => {
		const first = rows(ALL_RIGHT, "a1");
		const second = rows(ALL_RIGHT, "a2");
		assert.notEqual(first[0]!.attemptId, second[0]!.attemptId);
		assert.deepEqual(first.map((r) => r.fingerprint), second.map((r) => r.fingerprint));
		assert.equal(new Set(first.map((r) => r.fingerprint)).size, first.length);
		assert.ok(first.every((r) => r.fingerprint && r.evidenceVersion === 2));
	});

	it("moves skill progress through the ordinary rules: a first exam never verifies, a later one can, a retake cannot", () => {
		const day = (d: string, rowsFor: ReturnType<typeof rows>) => rowsFor.map((r) => ({ ...r, localDate: d, recordedAt: new Date(zonedEpoch(d, "10:00", TZ)).toISOString() }));
		const first = day("2026-12-13", rows(ALL_RIGHT, "a1"));
		assert.equal(skillProgress("s1", first).status, "learning", "an exam alone does not max a skill");
		// Practised earlier (a miss on the 12th), then the exam on the 13th with 100%.
		const practised = [{ ...first[0]!, attemptId: "c:1", localDate: "2026-12-12", outcome: "movedOn" as const, fingerprint: "other", recordedAt: new Date(zonedEpoch("2026-12-12", "10:00", TZ)).toISOString() }];
		assert.equal(skillProgress("s1", [...practised, ...first]).status, "verified");
		// The same exam again on the 14th cannot verify a skill it did not already verify.
		const retake = day("2026-12-14", rows(ALL_RIGHT, "a2"));
		assert.equal(skillProgress("s2", [...first, ...retake]).status, "learning");
		// But a poor retake does reopen a Verified skill.
		const poor = day("2026-12-14", rows({}, "a3"));
		assert.equal(skillProgress("s1", [...practised, ...first, ...poor]).status, "reopened");
	});
});

/**
 * Imported practice exams end to end over an ISOLATED data profile:
 * import onto the matching goal, resume a draft, grade, and the effect on
 * the goal's skill progress, readiness, next step and Today queue.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-exams-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService, StudyGoalsError } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");
const core = await import("../src/core/study-goals/index.ts");
type StudyGoal = import("../src/core/study-goals/index.ts").StudyGoal;
type StudyEvidence = import("../src/core/study-goals/index.ts").StudyEvidence;

const TZ = "America/Denver";
const at = (date: string, time = "10:00") => core.zonedEpoch(date, time, TZ);
const SAMPLE = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "practice-exams", "sample.exam.json"), "utf8");
const ALL_RIGHT = { q1: "b", q2: ["a", "c"], q3: true, q4: "slow steaming", q5: "a", q6: "b", "p7-1": "100", "p7-2": "12.5", p8: "3279.04" };
/** s1 100%, s2 100%, s3 25%: only the third topic is weak. */
const WEAK_S3 = { q1: "b", q2: ["a", "c"], q3: true, q4: "slow steaming", "p7-1": "100", "p7-2": "12.5", q5: "a" };

function goal(over: Partial<StudyGoal> = {}): StudyGoal {
	return {
		id: "g", title: "SCM 100 Final", course: "SCM 100", status: "active", tz: TZ,
		deadline: { date: "2026-12-15", time: "18:20", tz: TZ },
		format: { description: "", parts: [] },
		skills: [
			{ id: "s1", name: "Costs", weight: 40, order: 0, partLabels: [], evidence: [] },
			{ id: "s2", name: "Modes", weight: 30, order: 1, partLabels: [], evidence: [] },
			{ id: "s3", name: "Freight", weight: 30, order: 2, partLabels: [], evidence: [] },
		],
		sourceIds: [], proposalKey: "p", mockTarget: 0.8,
		createdAt: new Date(at("2026-12-01")).toISOString(), confirmedAt: new Date(at("2026-12-01")).toISOString(),
		...over,
	};
}

const store = createStudyGoalsStore(STUDY_GOALS_DIR);
function service() {
	return createStudyGoalsService({
		store,
		chats: { getChat: (id) => stores.chatStore.getChat(id), createChat: (t, k) => stores.chatStore.createChat(t, k), listChats: () => stores.chatStore.listChats(), stampSettings: () => {} },
		proposerEngine: async () => ({ refused: new StudyGoalsError("no model", 503) }),
		convertPdf: async () => ({ kind: "converted", text: "" }),
		resolveLearnerPath: (p) => p,
	});
}
function reset(...goals: StudyGoal[]) {
	fs.rmSync(STUDY_GOALS_DIR, { recursive: true, force: true });
	store.update((r) => { r.goals.push(...goals); });
}
const clean = (skillId: string, date: string, n: number, outcome: StudyEvidence["outcome"] = "solved"): StudyEvidence => ({
	attemptId: `c:${skillId}:${n}`, goalId: "g", skillId, activityType: "practice", firstAttempt: true, aided: false, outcome, localDate: date, tz: TZ,
	recordedAt: new Date(at(date, "09:00") + n).toISOString(), evidenceVersion: 2, fingerprint: `fp-${skillId}-${n}`,
});
const status = (skillId: string, now: number) => service().today(now, TZ).progress[0]!.skills.find((s) => s.skillId === skillId)!.status;

describe("import", () => {
	beforeEach(() => reset(goal()));

	it("attaches the exam to the goal whose course matches goalMatch, ignoring case and punctuation", () => {
		const result = service().importPracticeExam(SAMPLE.replace('"goalMatch": "SCM 100"', '"goalMatch": "scm-100"'), at("2026-12-13"));
		assert.deepEqual([result.goalId, result.replaced, result.exam.items, result.exam.totalPoints], ["g", false, 9, 100]);
		assert.equal(store.readPracticeExams("g")!.exams[0]!.exam.id, "sample-scm-final");
		assert.equal(service().today(at("2026-12-13"), TZ).practiceExams.g![0]!.title, "SCM 100 Sample Practice Final");
	});

	it("falls back to the goal title when no course matches, and prefers the active goal when several do", () => {
		reset(goal({ course: undefined }), goal({ id: "g2", status: "paused", course: undefined }));
		assert.equal(service().importPracticeExam(SAMPLE, at("2026-12-13")).goalId, "g");
		reset(goal({ id: "a", status: "paused" }), goal({ id: "b" }));
		assert.equal(service().importPracticeExam(SAMPLE, at("2026-12-13")).goalId, "b");
		reset(goal({ id: "a" }), goal({ id: "b" }));
		assert.throws(() => service().importPracticeExam(SAMPLE, at("2026-12-13")), /Several Study Goals match/);
	});

	it("explains a missing goal, unknown skills, bad JSON and bad schema, and stores nothing", () => {
		assert.throws(() => service().importPracticeExam(SAMPLE.replaceAll("SCM 100", "FIN 355"), 0), /No Study Goal matches "FIN 355"/);
		assert.throws(() => service().importPracticeExam(SAMPLE.replaceAll('"skill": "s3"', '"skill": "s9"'), 0), /not on "SCM 100 Final": s9/);
		assert.throws(() => service().importPracticeExam("{ nope", 0), /not valid JSON/);
		assert.throws(() => service().importPracticeExam(SAMPLE.replace('"totalPoints": 100', '"totalPoints": 5'), 0), (e: unknown) => e instanceof StudyGoalsError && e.status === 400 && /add up to 100/.test(e.message));
		assert.equal(store.readPracticeExams("g"), null);
	});

	it("re-importing the same id replaces the exam and keeps the attempts and the saved draft", () => {
		const svc = service();
		svc.importPracticeExam(SAMPLE, at("2026-12-13"));
		svc.practiceExam("g", "sample-scm-final", at("2026-12-13"), true);
		svc.submitPracticeExam("g", "sample-scm-final", { answers: ALL_RIGHT }, at("2026-12-13", "11:00"), TZ);
		svc.savePracticeDraft("g", "sample-scm-final", { answers: { q1: "a", gone: "x" } }, at("2026-12-13", "12:00"));
		const again = svc.importPracticeExam(SAMPLE.replace("SCM 100 Sample Practice Final", "Renamed"), at("2026-12-13", "13:00"));
		assert.equal(again.replaced, true);
		const saved = store.readPracticeExams("g")!;
		assert.deepEqual([saved.exams.length, saved.exams[0]!.exam.title, saved.exams[0]!.attempts.length, saved.exams[0]!.draft?.answers], [1, "Renamed", 1, { q1: "a" }]);
	});

	it("an imported exam is served without its answers", () => {
		const view = service().importPracticeExam(SAMPLE, 0) && service().practiceExam("g", "sample-scm-final", 0);
		assert.equal(view.exam.items.length, 9);
		assert.ok(!JSON.stringify(view).includes("3279.04"));
	});
});

describe("taking an exam", () => {
	beforeEach(() => { reset(goal()); service().importPracticeExam(SAMPLE, at("2026-12-13", "09:00")); });

	it("starts the clock once, saves as you go, and resumes where you left off", () => {
		const svc = service();
		const first = svc.practiceExam("g", "sample-scm-final", at("2026-12-13", "10:00"), true);
		assert.equal(first.elapsedSeconds, 0);
		svc.savePracticeDraft("g", "sample-scm-final", { answers: { q1: "b", q2: ["a"], p8: "12", unknown: "x", q3: { bad: 1 } }, flagged: ["q2", "nope"], at: 99 }, at("2026-12-13", "10:05"));
		const resumed = svc.practiceExam("g", "sample-scm-final", at("2026-12-13", "10:20"), true);
		assert.equal(resumed.elapsedSeconds, 20 * 60, "the clock kept running from the first start");
		assert.deepEqual(resumed.draft!.answers, { q1: "b", q2: ["a"], p8: "12" });
		assert.deepEqual([resumed.draft!.flagged, resumed.draft!.at], [["q2"], 8]);
		assert.equal(service().today(at("2026-12-13", "10:20"), TZ).practiceExams.g![0]!.inProgress, true);
	});

	it("abandoning discards the draft without grading", () => {
		const svc = service();
		svc.practiceExam("g", "sample-scm-final", 1, true);
		svc.discardPracticeDraft("g", "sample-scm-final");
		assert.equal(svc.practiceExam("g", "sample-scm-final", 2).draft, undefined);
		assert.equal(store.readEvidence().length, 0);
	});

	it("will not submit before starting, with an unknown exam, or without a zone", () => {
		const svc = service();
		assert.throws(() => svc.submitPracticeExam("g", "sample-scm-final", {}, 1, TZ), /Start the exam first/);
		assert.throws(() => svc.submitPracticeExam("g", "nope", {}, 1, TZ), (e: unknown) => e instanceof StudyGoalsError && e.status === 404);
		svc.practiceExam("g", "sample-scm-final", 1, true);
		assert.throws(() => svc.submitPracticeExam("g", "sample-scm-final", {}, 1, ""), /Unknown time zone/);
	});
});

describe("effect on the goal", () => {
	beforeEach(() => { reset(goal()); service().importPracticeExam(SAMPLE, at("2026-12-12", "09:00")); });
	const sit = (answers: object, date: string, time = "10:00", minutes = 30) => {
		const svc = service();
		svc.practiceExam("g", "sample-scm-final", at(date, time), true);
		return svc.submitPracticeExam("g", "sample-scm-final", { answers }, at(date, time) + minutes * 60_000, TZ);
	};

	it("grades, stores the attempt with a timestamp and keeps every retake in the history", () => {
		const first = sit(WEAK_S3, "2026-12-13");
		assert.deepEqual([first.attempt.grade.earned, first.attempt.grade.total, first.attempt.seconds, first.attempt.localDate], [70, 100, 1800, "2026-12-13"]);
		assert.deepEqual(first.attempt.effects, [{ skillId: "s1", outcome: "clean" }, { skillId: "s2", outcome: "clean" }, { skillId: "s3", outcome: "miss" }]);
		const second = sit(ALL_RIGHT, "2026-12-14");
		assert.equal(second.attempts.length, 2);
		assert.deepEqual(second.attempts.map((a) => a.grade.earned), [70, 100]);
		assert.equal(service().practiceExam("g", "sample-scm-final", 0).draft, undefined, "the draft is cleared on submit");
		const summary = service().today(at("2026-12-14", "12:00"), TZ).practiceExams.g![0]!;
		assert.deepEqual(summary.attempts.map((a) => a.earned), [70, 100]);
	});

	it("writes one evidence row per skill through the ordinary evidence store, once", () => {
		sit(WEAK_S3, "2026-12-13");
		const rows = store.readEvidence();
		assert.deepEqual(rows.map((r) => [r.skillId, r.outcome, r.localDate]), [["s1", "solved", "2026-12-13"], ["s2", "solved", "2026-12-13"], ["s3", "movedOn", "2026-12-13"]]);
		assert.ok(rows.every((r) => r.goalId === "g" && r.evidenceVersion === 2 && r.fingerprint));
		// Submitting the same attempt row ids again adds nothing.
		assert.equal(store.appendEvidence(rows).length, 0);
	});

	it("an exam is strong evidence but never instantly maxes a skill", () => {
		sit(ALL_RIGHT, "2026-12-13");
		for (const s of ["s1", "s2", "s3"]) assert.equal(status(s, at("2026-12-13", "12:00")), "learning", s);
		const t = service().today(at("2026-12-13", "12:00"), TZ);
		assert.equal(t.progress[0]!.verified, 0);
		assert.equal(core.goalReadiness(t.goals[0]!, t.progress[0]!, at("2026-12-13", "12:00"), TZ, 4).readyPct, 0);
		assert.equal(core.goalReadiness(t.goals[0]!, t.progress[0]!, at("2026-12-13", "12:00"), TZ, 4).inProgressPct, 100);
	});

	it("verifies a skill that was already in progress when it scores 70%+, and readiness follows", () => {
		store.appendEvidence([clean("s1", "2026-12-12", 1, "movedOn"), clean("s2", "2026-12-12", 2, "movedOn")]);
		sit(WEAK_S3, "2026-12-13");
		const now = at("2026-12-13", "12:00");
		assert.deepEqual(["s1", "s2", "s3"].map((s) => status(s, now)), ["verified", "verified", "learning"]);
		const t = service().today(now, TZ);
		const readiness = core.goalReadiness(t.goals[0]!, t.progress[0]!, now, TZ, 4);
		assert.equal(readiness.readyPct, 70);
		assert.deepEqual(readiness.know.map((k) => k.skillId), ["s1", "s2"]);
		assert.deepEqual(readiness.shaky.map((k) => k.skillId), ["s3"]);
	});

	it("a retake of the same exam cannot verify a skill, but a bad retake reopens a Verified one", () => {
		store.appendEvidence([clean("s1", "2026-12-11", 1, "movedOn")]);
		sit(ALL_RIGHT, "2026-12-12");
		assert.equal(status("s1", at("2026-12-12", "12:00")), "verified");
		assert.equal(status("s2", at("2026-12-12", "12:00")), "learning");
		sit(ALL_RIGHT, "2026-12-13");
		assert.equal(status("s2", at("2026-12-13", "12:00")), "learning", "same questions again do not count as a fresh solve");
		sit({ q5: "a" }, "2026-12-14");
		assert.equal(status("s1", at("2026-12-14", "12:00")), "reopened");
	});

	it("points what to study next at the weakest skill, then moves on after a clean solve", () => {
		store.appendEvidence([clean("s1", "2026-12-12", 1, "movedOn"), clean("s2", "2026-12-12", 2, "movedOn")]);
		sit(WEAK_S3, "2026-12-13");
		const now = at("2026-12-13", "12:00");
		const guide = service().today(now, TZ).guides.g!;
		assert.deepEqual(guide.step, { skillId: "s3", type: "practice", kind: "fix" });
		const queue = service().today(now, TZ).queue;
		assert.equal(queue.upcoming[0]!.skillId, "s3", "the Today queue leads with it too");
		// A later clean practice solve of the weak skill releases the pointer.
		store.appendEvidence([{ ...clean("s3", "2026-12-13", 3), recordedAt: new Date(at("2026-12-13", "14:00")).toISOString() }]);
		assert.notEqual(service().today(at("2026-12-13", "15:00"), TZ).guides.g!.step?.kind, "fix");
	});

	it("orders several weak skills weakest first", () => {
		// s1 0%, s2 50%, s3 100%.
		sit({ q3: true, q5: "a", q6: "b", p8: "3279.04" }, "2026-12-13");
		assert.deepEqual(service().today(at("2026-12-13", "12:00"), TZ).guides.g!.step, { skillId: "s1", type: "practice", kind: "fix" });
	});

	it("counts the time spent toward the study streak", () => {
		sit(ALL_RIGHT, "2026-12-13", "10:00", 45);
		assert.deepEqual(store.readExamTime().map((e) => [e.localDate, e.minutes]), [["2026-12-13", 45]]);
	});

	it("caps a forgotten attempt's time at the exam's limit", () => {
		const svc = service();
		svc.practiceExam("g", "sample-scm-final", at("2026-12-13", "08:00"), true);
		svc.submitPracticeExam("g", "sample-scm-final", { answers: ALL_RIGHT }, at("2026-12-13", "20:00"), TZ);
		assert.equal(store.readExamTime()[0]!.minutes, 60);
	});

	it("never touches an older build's files: no schema bump, practice data lives in its own folder", () => {
		sit(ALL_RIGHT, "2026-12-13");
		assert.equal(store.read().version, core.STUDY_GOALS_SCHEMA_VERSION);
		assert.ok(fs.existsSync(path.join(STUDY_GOALS_DIR, "practice-exams", "g.json")));
	});
});

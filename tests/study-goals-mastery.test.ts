/**
 * Mastery Exam and achievements: format and slot allocation, pass bar,
 * unlock, fail → Shaky → fix → retake, medals, badges and the streak, end to
 * end over an isolated data profile with a faux provider.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mastery-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService, StudyGoalsError } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");
const core = await import("../src/core/study-goals/index.ts");
type PiEngine = import("../src/agent/models.ts").PiEngine;
type StudyGoal = import("../src/core/study-goals/index.ts").StudyGoal;
type StudyEvidence = import("../src/core/study-goals/index.ts").StudyEvidence;
type StudyActivity = import("../src/core/study-goals/index.ts").StudyActivity;

const TZ = "America/Denver";
const at = (date: string, time = "12:00") => core.zonedEpoch(date, time, TZ);

let seq = 0;
function row(skillId: string, localDate: string, extra: Partial<StudyEvidence> = {}): StudyEvidence {
	seq++;
	return {
		attemptId: `c:${seq}`, goalId: "g", skillId, activityType: "practice", firstAttempt: true, aided: false, outcome: "solved",
		localDate, tz: TZ, recordedAt: new Date(at(localDate, "10:00") + seq).toISOString(), evidenceVersion: 2, fingerprint: `f${seq}`, ...extra,
	};
}

function goal(extra: Partial<StudyGoal> = {}, skills = 2): StudyGoal {
	return {
		id: "g", title: "Exam", status: "active", deadline: { date: "2026-12-17", tz: TZ }, tz: TZ, format: { description: "", parts: [] },
		skills: Array.from({ length: skills }, (_, order) => ({ id: `s${order + 1}`, name: `Topic ${order + 1}`, weight: 100 / skills, order, partLabels: [], evidence: [] })),
		sourceIds: ["src1"], proposalKey: "p", mockTarget: 0.8, createdAt: new Date(at("2026-12-01")).toISOString(), confirmedAt: new Date(at("2026-12-01")).toISOString(),
		...extra,
	};
}

const counts = (format: { sections: Array<{ kind: string; count: number; points: number }> }) => format.sections.map((s) => [s.kind, s.count, s.points]);

describe("mastery format", () => {
	it("uses the course's real format by default", () => {
		assert.deepEqual(counts(core.masteryFormat(goal({ course: "FIN 355" }))), [["true-false", 20, 40], ["multiple-choice", 30, 60]]);
		assert.match(core.masteryFormat(goal({ course: "FIN 355" })).notes, /unconditionally true or it is false/);
		assert.deepEqual(counts(core.masteryFormat(goal({ course: "MGT 301" }))), [["multiple-choice", 22, 55], ["problem", 4, 45]]);
		assert.deepEqual(counts(core.masteryFormat(goal({ title: "ACT 301 Final" }))), [["multiple-choice", 25, 75], ["problem", 3, 25]]);
		assert.deepEqual(counts(core.masteryFormat(goal({ course: "MKT 300" }))), [["multiple-choice", 20, 70], ["problem", 2, 30]]);
	});

	it("keeps an edited format and refuses a broken one", () => {
		const edited = { sections: [{ kind: "multiple-choice" as const, count: 10, points: 100, minutesEach: 1 }], notes: "n" };
		assert.deepEqual(core.masteryFormat(goal({ course: "FIN 355", mastery: edited })), edited);
		assert.deepEqual(core.parseMasteryFormat(edited), edited);
		assert.ok("error" in core.parseMasteryFormat({ sections: [], notes: "" }));
		assert.ok("error" in core.parseMasteryFormat({ sections: [{ kind: "essay", count: 1, points: 1, minutesEach: 1 }] }));
	});

	it("sizes topics by weight, gives every topic at least 2, and puts problems on problem topics", () => {
		const g = goal({
			course: "ACT 301",
			format: { description: "", parts: [{ label: "Problems", points: 25, itemCount: 3, itemType: "problem", evidence: [] }] },
		}, 9);
		g.skills[0] = { ...g.skills[0]!, weight: 40, partLabels: ["Problems"] };
		const slots = core.masterySlots(g);
		assert.equal(slots.length, 28);
		assert.deepEqual(slots.filter((s) => s.kind === "problem").map((s) => s.skillId), ["s1", "s1", "s1"]);
		const per = g.skills.map((skill) => slots.filter((s) => s.skillId === skill.id).length);
		assert.ok(per.every((n) => n >= 2), String(per));
		assert.ok(per[0]! > per[1]!, String(per));
		assert.equal(Math.round(slots.reduce((n, s) => n + s.points, 0)), 100);
	});

	it("grows a section when there are more topics than the format can cover twice", () => {
		const g = goal({ mastery: { sections: [{ kind: "multiple-choice", count: 4, points: 100, minutesEach: 2 }], notes: "" } }, 5);
		assert.equal(core.masterySlots(g).length, 10);
	});
});

describe("mastery format edge cases", () => {
	it("still gives every topic 2 questions, with real points, for open-only and True/False-only formats", () => {
		for (const kind of ["problem", "true-false"] as const) {
			const g = goal({
				format: { description: "", parts: [{ label: "Problems", points: 1, itemType: "problem", evidence: [] }] },
				mastery: { sections: [{ kind, count: 2, points: 100, minutesEach: 2 }], notes: "" },
			}, 4);
			g.skills[0] = { ...g.skills[0]!, partLabels: ["Problems"] };
			const slots = core.masterySlots(g);
			assert.ok(slots.every((slot) => slot.kind === kind), kind);
			assert.deepEqual(g.skills.map((skill) => slots.filter((slot) => slot.skillId === skill.id).length), [2, 2, 2, 2]);
			assert.equal(Math.round(slots.reduce((n, slot) => n + slot.points, 0)), 100);
		}
	});
});

describe("pass bar", () => {
	const slots = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ id: `q${n}`, kind: "multiple-choice" as const, skillId: n <= 5 ? "a" : "b", points: 10 }));
	const credits = (wrong: number[], partial: Record<string, number> = {}) =>
		Object.fromEntries(slots.map((s, i) => [s.id, partial[s.id] ?? (wrong.includes(i + 1) ? 0 : 1)]));

	it("needs 80% overall and 70% in every topic", () => {
		assert.equal(core.scoreMastery(slots, credits([1, 6])).passed, true, "80% overall, 80% each");
		const weakTopic = core.scoreMastery(slots, credits([1, 2]));
		assert.equal(weakTopic.score, 0.8);
		assert.equal(weakTopic.passed, false, "topic a is at 60%");
		assert.equal(core.scoreMastery(slots, credits([1, 6, 7])).passed, false, "70% overall");
	});

	it("counts partial credit", () => {
		const r = core.scoreMastery(slots, credits([], { q1: 0.5, q2: 0.5, q6: 0.5, q7: 0.5 }));
		assert.equal(r.score, 0.8);
		assert.deepEqual(r.topics.map((t) => t.score), [0.8, 0.8]);
		assert.equal(r.passed, true);
	});
});

describe("exam misses", () => {
	const miss = { localDate: "2026-12-12", recordedAt: new Date(at("2026-12-12", "15:00")).toISOString() };
	const verified = [row("s1", "2026-12-10"), row("s1", "2026-12-11")];

	it("reopen a Verified topic until a clean solve on a later day", () => {
		assert.equal(core.skillProgress("s1", verified).status, "verified");
		assert.equal(core.skillProgress("s1", verified, [], [miss]).status, "reopened");
		const sameDay = row("s1", "2026-12-12", { recordedAt: new Date(at("2026-12-12", "16:00")).toISOString() });
		assert.equal(core.skillProgress("s1", [...verified, sameDay], [], [miss]).status, "reopened");
		assert.equal(core.skillProgress("s1", [...verified, row("s1", "2026-12-13")], [], [miss]).status, "verified");
	});

	it("make an untouched topic Shaky", () => {
		assert.equal(core.skillProgress("s1", [], [], [miss]).status, "learning");
	});

	it("are what Continue drills, first, until a clean solve that day", () => {
		const g = goal({}, 3);
		const record = { goals: [g], activities: [], snoozes: [], settings: { dayStartHour: 4 }, examMisses: { g: [{ skillId: "s2", ...miss }] } } as never;
		const evidence = [row("s1", "2026-12-12")];
		assert.deepEqual(core.goalGuide(record, evidence, g, at("2026-12-12", "18:00"), TZ, new Set()).step, { skillId: "s2", type: "practice", kind: "fix" });
		const solved = row("s2", "2026-12-12", { recordedAt: new Date(at("2026-12-12", "17:00")).toISOString() });
		assert.notEqual(core.goalGuide(record, [...evidence, solved], g, at("2026-12-12", "18:00"), TZ, new Set()).step?.kind, "fix");
		assert.equal(core.goalGuide(record, [...evidence, solved], g, at("2026-12-13"), TZ, new Set()).step?.kind, "fix");
	});
});

describe("medals and badges", () => {
	it("a badge needs 3 clean solves of different problems on 2 or more days", () => {
		assert.equal(core.problemBadge([row("s1", "2026-12-10"), row("s1", "2026-12-10"), row("s1", "2026-12-10")]), false);
		assert.equal(core.problemBadge([row("s1", "2026-12-10"), row("s1", "2026-12-11")]), false);
		assert.equal(core.problemBadge([row("s1", "2026-12-10"), row("s1", "2026-12-10"), row("s1", "2026-12-11")]), true);
		assert.equal(core.problemBadge([row("s1", "2026-12-10", { fingerprint: "x" }), row("s1", "2026-12-11", { fingerprint: "x" }), row("s1", "2026-12-11")]), false);
		assert.equal(core.problemBadge([row("s1", "2026-12-10", { aided: true }), row("s1", "2026-12-10"), row("s1", "2026-12-11")]), false);
	});

	it("bronze for practice, silver for Verified, gold for Verified and passed in an exam", () => {
		assert.equal(core.topicMedal([], "gap", false), null);
		assert.equal(core.topicMedal([row("s1", "2026-12-10", { outcome: "movedOn" })], "learning", false), "bronze");
		assert.equal(core.topicMedal([row("s1", "2026-12-10")], "verified", false), "silver");
		assert.equal(core.topicMedal([row("s1", "2026-12-10")], "verified", true), "gold");
		assert.equal(core.topicMedal([row("s1", "2026-12-10")], "reopened", true), "bronze");
	});
});

describe("streak", () => {
	const block = (localDate: string, minutes = 30, extra: Partial<StudyActivity> = {}): StudyActivity => ({
		id: `${localDate}:${++seq}`, goalId: "g", skillId: "s1", type: "practice", status: "open", minutes, localDate, tz: TZ,
		launchedAt: new Date(at(localDate)).toISOString(), ...extra,
	});
	const full = (date: string) => [block(date), block(date)];
	const streak = (activities: StudyActivity[], now: number, tz = TZ, examTime: Array<{ id: string; localDate: string; minutes: number }> = []) =>
		core.studyStreak({ activities, examTime, budgetMinutes: 60, now, tz, dayStartHour: 4 });

	it("counts consecutive days that met the budget; today unfinished does not break it", () => {
		const days = [...full("2026-12-08"), ...full("2026-12-09"), block("2026-12-10")];
		assert.equal(streak(days, at("2026-12-10")), 2);
		assert.equal(streak([...days, block("2026-12-10")], at("2026-12-10")), 3);
	});

	it("a missed day resets it", () => {
		assert.equal(streak([...full("2026-12-07"), ...full("2026-12-09")], at("2026-12-09")), 1);
		assert.equal(streak(full("2026-12-07"), at("2026-12-09")), 0);
	});

	it("ignores unanswered and unfinished launches, and adds exam time", () => {
		assert.equal(streak([block("2026-12-09"), block("2026-12-09", 30, { charged: false }), block("2026-12-09", 30, { status: "launching" })], at("2026-12-09")), 0);
		assert.equal(streak([block("2026-12-09")], at("2026-12-09"), TZ, [{ id: "e", localDate: "2026-12-09", minutes: 30 }]), 1);
	});

	it("rolls the day over at 4am in the learner's zone, across a DST change", () => {
		const days = [...full("2026-12-09"), ...full("2026-12-10")];
		assert.equal(streak(days, at("2026-12-12", "03:59")), 2, "still the 11th");
		assert.equal(streak(days, at("2026-12-12", "04:01")), 0);
		// The same instant is already the 12th in Tokyo and still the 11th in Denver.
		assert.equal(streak(days, at("2026-12-11", "20:00"), "Asia/Tokyo"), 0);
		assert.equal(streak([...full("2026-10-31"), ...full("2026-11-01"), ...full("2026-11-02")], at("2026-11-02", "23:00")), 3);
	});
});

// ── service: unlock → fail → fix → retake → pass ──

const submit = (name: string, args: Record<string, unknown>) => fauxAssistantMessage([fauxToolCall(name, args as never)], { stopReason: "toolUse" });

function engineOf(...responses: Array<ReturnType<typeof submit>>): PiEngine {
	const fake = createFauxCore({});
	fake.setResponses(responses.map((response) => () => response));
	return { model: fake.getModel(), streamFn: fake.streamSimple };
}

function service(engine: PiEngine | null) {
	return createStudyGoalsService({
		store: createStudyGoalsStore(STUDY_GOALS_DIR),
		chats: {
			getChat: (id) => stores.chatStore.getChat(id),
			createChat: (title, kind) => stores.chatStore.createChat(title, kind),
			listChats: () => stores.chatStore.listChats(),
			stampSettings: () => {},
		},
		proposerEngine: async () => engine ?? { refused: new StudyGoalsError("no cheap model", 503, "models_not_configured") },
		convertPdf: async () => ({ kind: "converted", text: "pdf text" }),
		resolveLearnerPath: (p) => p,
	});
}

describe("Mastery Exam service", () => {
	const store = createStudyGoalsStore(STUDY_GOALS_DIR);
	const mastery = { sections: [{ kind: "multiple-choice" as const, count: 4, points: 80, minutesEach: 2 }, { kind: "problem" as const, count: 1, points: 20, minutesEach: 10 }], notes: "" };
	store.writeSourceText("src1", "Course material.");
	store.update((r) => {
		r.sources.push({ id: "src1", name: "notes.md", kind: "markdown", bytes: 10, importedAt: new Date(at("2026-12-01")).toISOString(), textChars: 16 });
		r.goals.push(goal({ mastery }));
	});

	/** Both topics Verified: clean solves on two earlier days. */
	const verify = (dates: string[], skills = ["s1", "s2"]) => store.appendEvidence(skills.flatMap((id) => dates.map((date) => row(id, date))));
	const questions = (prefix: string) => {
		const slots = core.masterySlots(goal({ mastery }));
		return submit("submit_mastery_exam", {
			questions: slots.map((slot, i) => ({
				slot: slot.id, question: `${prefix} question ${i + 1}?`, solution: "PRIVATE KEY",
				...(slot.kind === "problem" ? {} : { choices: ["right", "w1", "w2", "w3"], correctChoice: 0 }),
			})),
		});
	};
	const grade = (credit: number) => submit("submit_open_grades", { verdicts: [{ itemId: "q5", credit, feedback: "Show the setup." }] });
	const answers = (items: Array<{ id: string; kind: string; skillId: string }>, wrongSkill?: string) =>
		Object.fromEntries(items.map((item) => [item.id, item.kind === "problem" ? "work" : item.skillId === wrongSkill ? "1" : "0"]));
	const view = (now: number) => {
		const today = service(null).today(now, TZ);
		return { mastery: today.mastery.g!, achievements: today.achievements.g!, progress: today.progress[0]!, guide: today.guides.g!, streak: today.streak };
	};

	it("is locked before Ready unless the learner asks anyway", async () => {
		assert.equal(view(at("2026-12-12")).mastery.unlocked, false);
		await assert.rejects(service(null).startMastery("g", false, TZ), /every topic is Verified/);
	});

	it("fails on one weak topic, reopens it, and shows per-question feedback", async () => {
		verify(["2026-12-10", "2026-12-11"]);
		assert.equal(view(at("2026-12-12")).mastery.unlocked, true);
		assert.equal(view(at("2026-12-12")).achievements.medals.s1, "silver");
		const exam = await service(engineOf(questions("first"))).startMastery("g", false, TZ);
		assert.equal(exam.items.length, 5);
		assert.equal(exam.secondsLeft, 4 * 120 + 600);
		assert.doesNotMatch(JSON.stringify(exam), /PRIVATE|correctChoice/);
		const weak = exam.items.find((item) => item.kind === "multiple-choice" && item.skillId === "s2")!.skillId;
		const done = await service(engineOf(grade(100))).submitMastery("g", exam.id, answers(exam.items, weak), at("2026-12-12", "15:00"), TZ);
		assert.equal(done.result?.mastery?.passed, false);
		assert.equal(done.result?.mastery?.beforeReady, false);
		assert.equal(done.result?.verdicts.at(-1)?.feedback, "Show the setup.");
		const after = view(at("2026-12-12", "16:00"));
		assert.equal(after.progress.skills.find((s) => s.skillId === "s2")?.status, "reopened");
		assert.equal(after.progress.skills.find((s) => s.skillId === "s1")?.status, "verified");
		assert.equal(after.mastery.unlocked, false);
		assert.equal(after.mastery.mastered, undefined);
		assert.deepEqual(after.guide.step, { skillId: "s2", type: "practice", kind: "fix" });
		assert.equal(service(null).reviewMastery("g")?.id, exam.id);
	});

	it("unlocks a retake with new questions once re-Verified, and a pass earns badge and gold", async () => {
		verify(["2026-12-13"], ["s2"]);
		assert.equal(view(at("2026-12-13")).mastery.unlocked, true);
		const repeat = questions("first");
		const exam = await service(engineOf(repeat, questions("second"))).startMastery("g", false, TZ);
		assert.match(exam.items[0]!.question, /^second/, "repeated questions are refused");
		const done = await service(engineOf(grade(80))).submitMastery("g", exam.id, answers(exam.items), at("2026-12-13", "15:00"), TZ);
		assert.equal(done.result?.score, 0.96);
		assert.equal(done.result?.mastery?.passed, true);
		const after = view(at("2026-12-13", "16:00"));
		assert.deepEqual(after.mastery.mastered, { localDate: "2026-12-13", score: 0.96 });
		assert.equal(after.achievements.medals.s1, "gold");
		assert.equal(after.achievements.medals.s2, "gold");
		await assert.rejects(service(null).startMastery("g", true, TZ), /already mastered/i);
	});

	it("records 'taken before Ready' for an early exam", async () => {
		store.update((r) => { r.goals.push(goal({ id: "h", mastery, proposalKey: "q" })); });
		const exam = await service(engineOf(questions("early"))).startMastery("h", true, TZ);
		const done = await service(engineOf(grade(100))).submitMastery("h", exam.id, answers(exam.items), at("2026-12-13", "18:00"), TZ);
		assert.equal(done.result?.mastery?.passed, true);
		assert.equal(done.result?.mastery?.beforeReady, true);
	});

	it("saves an edited format with the goal", () => {
		const current = store.read().goals[0]!;
		const edited = { sections: [{ kind: "true-false" as const, count: 6, points: 100, minutesEach: 1 }], notes: "T/F" };
		const updated = service(null).updateGoal("g", {
			title: current.title, deadline: current.deadline, tz: TZ, format: current.format, mastery: edited,
			skills: current.skills.map((s) => ({ ...s })),
		});
		assert.deepEqual(updated.mastery, edited);
	});
});

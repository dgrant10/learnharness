/** The guided path: one best next step per exam, unlocks and locks. Pure. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { goalGuide, teachCheckPassed, unlockSolves, zonedEpoch } from "../src/core/study-goals/index.ts";
import type { StudyActivity, StudyEvidence, StudyGoal, StudyGoalsRecord } from "../src/core/study-goals/index.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const TZ = "America/Denver";
const at = (date: string, time = "12:00") => zonedEpoch(date, time, TZ);

let seq = 0;
function row(skillId: string, localDate: string, outcome: StudyEvidence["outcome"] = "solved", fingerprint?: string): StudyEvidence {
	seq++;
	return {
		attemptId: `c:${seq}`, goalId: "g", skillId, activityType: "practice", firstAttempt: true, aided: false, outcome,
		localDate, tz: TZ, recordedAt: new Date(at(localDate, "10:00") + seq).toISOString(), evidenceVersion: 2, fingerprint: fingerprint ?? `f${seq}`,
	};
}

const open = (skillId: string, type: "teach" | "practice"): StudyActivity => ({
	id: `2026-12-05:g:${skillId}:${type}`, goalId: "g", skillId, type, chatId: `chat-${skillId}-${type}`, status: "open",
	minutes: 10, localDate: "2026-12-05", tz: TZ, launchedAt: new Date(at("2026-12-05")).toISOString(),
});

/** Four topics in list order; the third is the heaviest. */
function goal(date = "2026-12-20"): StudyGoal {
	return {
		id: "g", title: "Exam", status: "active", deadline: { date, tz: TZ }, format: { description: "", parts: [] },
		skills: [20, 20, 50, 10].map((weight, order) => ({ id: `s${order + 1}`, name: `Topic ${order + 1}`, weight, order, partLabels: [], evidence: [], itemType: "multiple-choice" as const })),
		sourceIds: [], proposalKey: "p", mockTarget: 0.8, createdAt: new Date(at("2026-12-01")).toISOString(), confirmedAt: new Date(at("2026-12-01")).toISOString(),
	};
}

function guide(options: { evidence?: StudyEvidence[]; activities?: StudyActivity[]; taught?: string[]; today?: string; exam?: string; omit?: string } = {}) {
	const g = goal(options.exam);
	const record = { goals: [g], activities: options.activities ?? [], snoozes: [], settings: { dayStartHour: 4 } } as unknown as StudyGoalsRecord;
	return goalGuide(record, options.evidence ?? [], g, at(options.today ?? "2026-12-05"), TZ, new Set(options.taught ?? []), options.omit);
}

describe("goalGuide: the one next step", () => {
	it("starts by teaching the first topic, even a multiple-choice one, and locks the rest", () => {
		const r = guide();
		assert.deepEqual(r.step, { skillId: "s1", type: "teach", kind: "learn" });
		assert.deepEqual(Object.keys(r.locked), ["s2", "s3", "s4"]);
		assert.equal(r.locked.s2, "Unlocks after Topic 1");
	});

	it("moves from teach to practice once a check question is right", () => {
		assert.equal(guide({ activities: [open("s1", "teach")] }).step?.type, "teach");
		assert.deepEqual(guide({ activities: [open("s1", "teach")], taught: ["s1"] }).step, { skillId: "s1", type: "practice", kind: "practice" });
		assert.equal(guide({ activities: [open("s1", "practice")] }).step?.type, "practice", "'I'm ready to practice' counts");
	});

	it("stays on a topic until two correct answers, then teaches the next", () => {
		const one = guide({ evidence: [row("s1", "2026-12-05")] });
		assert.equal(one.step?.skillId, "s1");
		assert.equal(one.unlockLeft.s1, 1);
		const two = guide({ evidence: [row("s1", "2026-12-05"), row("s1", "2026-12-05")] });
		assert.deepEqual(two.step, { skillId: "s2", type: "teach", kind: "learn" });
		assert.equal(two.unlockLeft.s1, 0);
		assert.ok(!("s1" in two.locked));
	});

	it("re-checks a passed Shaky topic on a later day, before starting a new one", () => {
		const evidence = [row("s1", "2026-12-04"), row("s1", "2026-12-04")];
		assert.deepEqual(guide({ evidence }).step, { skillId: "s1", type: "practice", kind: "recheck" });
	});

	it("finishes the topic in progress before a due re-check", () => {
		const evidence = [row("s1", "2026-12-04"), row("s1", "2026-12-04"), row("s2", "2026-12-05")];
		assert.equal(guide({ evidence }).step?.skillId, "s2");
	});

	it("takes new topics heaviest first inside 72 hours", () => {
		assert.equal(guide({ exam: "2026-12-07" }).step?.skillId, "s3");
	});

	it("moving on skips the current topic", () => {
		assert.equal(guide({ evidence: [row("s1", "2026-12-05")], omit: "s1" }).step?.skillId, "s2");
	});

	it("has no step once everything is passed and nothing is due; the practice exam is then open", () => {
		const evidence = ["s1", "s2", "s3", "s4"].flatMap((id) => [row(id, "2026-12-05"), row(id, "2026-12-05")]);
		const r = guide({ evidence });
		assert.equal(r.step, null);
		assert.equal(r.allPassed, true);
	});

	it("has no step for a past exam", () => {
		assert.equal(guide({ exam: "2026-12-01" }).step, null);
	});
});

describe("unlock counting", () => {
	it("counts only unaided first-try solves on different problems", () => {
		const rows = [row("s1", "2026-12-05", "solved", "same"), row("s1", "2026-12-05", "solved", "same"), row("s1", "2026-12-05", "movedOn"), { ...row("s1", "2026-12-05"), aided: true }];
		assert.equal(unlockSolves(rows), 1);
	});

	it("reads a correct teaching check, not a probe or a wrong answer", () => {
		const result = (tool: string, correct: boolean) => ({ role: "toolResult", isError: false, details: { kind: "quiz", tool, correct } }) as unknown as LhMessage;
		assert.equal(teachCheckPassed([result("quiz", true)]), true);
		assert.equal(teachCheckPassed([result("quiz", false), result("probe", true)]), false);
	});
});

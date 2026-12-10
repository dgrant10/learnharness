/** Readiness meter: share of points known/in progress, linear pace, buckets. Pure. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { goalReadiness, readinessGrowth, skillProgress, zonedEpoch } from "../src/core/study-goals/index.ts";
import type { GoalProgress, StudyEvidence, StudyGoal } from "../src/core/study-goals/index.ts";

const TZ = "America/Denver";
const at = (date: string, time = "12:00") => zonedEpoch(date, time, TZ);

let seq = 0;
function row(skillId: string, localDate: string, outcome: StudyEvidence["outcome"] = "solved"): StudyEvidence {
	seq++;
	return {
		attemptId: `c:${seq}`, goalId: "g", skillId, activityType: "practice", firstAttempt: true, aided: false, outcome,
		localDate, tz: TZ, recordedAt: new Date(at(localDate, "10:00") + seq).toISOString(), evidenceVersion: 2, fingerprint: `f${seq}`,
	};
}

/** Confirmed Dec 1, exam Dec 11: ten days of pace. */
function goal(weights: number[], dated = true): StudyGoal {
	return {
		id: "g", title: "Exam", status: "active",
		deadline: dated ? { date: "2026-12-11", tz: TZ } : null,
		format: { description: "", parts: [] },
		skills: weights.map((weight, order) => ({ id: `s${order + 1}`, name: `Skill ${order + 1}`, weight, order, partLabels: [], evidence: [] })),
		sourceIds: [], proposalKey: "p", mockTarget: 0.8,
		createdAt: new Date(at("2026-12-01")).toISOString(), confirmedAt: new Date(at("2026-12-01")).toISOString(),
	};
}

function readiness(g: StudyGoal, evidence: StudyEvidence[], today: string) {
	const progress: Pick<GoalProgress, "skills" | "deadlineAt"> = {
		skills: g.skills.map((s) => skillProgress(s.id, evidence)),
		deadlineAt: g.deadline ? at(g.deadline.date, "00:00") : null,
	};
	return goalReadiness(g, progress, at(today), TZ, 4);
}

/** First seen Dec 1, solved cleanly Dec 2: Verified. */
const verified = (skillId: string) => [row(skillId, "2026-12-01", "movedOn"), row(skillId, "2026-12-02")];

describe("goalReadiness", () => {
	it("splits points into Know it and in progress, normalized by the confirmed total", () => {
		const r = readiness(goal([30, 10, 10]), [...verified("s1"), row("s2", "2026-12-03")], "2026-12-03");
		assert.equal(r.readyPct, 60);
		assert.equal(r.inProgressPct, 20);
		assert.deepEqual([r.know.map((t) => t.skillId), r.shaky.map((t) => t.skillId), r.notStarted.map((t) => t.skillId)], [["s1"], ["s2"], ["s3"]]);
	});

	it("paces by calendar day: nothing is expected on the confirm day", () => {
		const r = readiness(goal([50, 50]), [], "2026-12-01");
		assert.equal(r.expectedPct, 0);
		assert.equal(r.status, "on-track");
		assert.equal(r.daysLeft, 10);
	});

	it("on track at or above today's pace", () => {
		const r = readiness(goal([50, 50]), verified("s1"), "2026-12-06");
		assert.equal(r.expectedPct, 50);
		assert.equal(r.status, "on-track");
		assert.equal(r.needTopics, 0);
	});

	it("behind is amber within 15 points and red beyond, counting the heaviest topics first", () => {
		const amber = readiness(goal([40, 30, 20, 10]), [], "2026-12-02");
		assert.deepEqual([amber.status, amber.severity, amber.needTopics], ["behind", "amber", 1]);
		const red = readiness(goal([40, 30, 20, 10]), [], "2026-12-08");
		assert.deepEqual([red.status, red.severity, red.needTopics], ["behind", "red", 2]);
	});

	it("behind is red inside 48 hours however small the gap", () => {
		const r = readiness(goal([91, 9]), verified("s1"), "2026-12-10");
		assert.equal(r.expectedPct, 90);
		assert.equal(r.status, "on-track");
		const behind = readiness(goal([85, 15]), verified("s1"), "2026-12-10");
		assert.deepEqual([behind.status, behind.severity], ["behind", "red"]);
	});

	it("Ready only when every point is known", () => {
		const r = readiness(goal([60, 40]), [...verified("s1"), ...verified("s2")], "2026-12-03");
		assert.equal(r.status, "ready");
		assert.equal(r.readyPct, 100);
	});

	it("undated and past goals show the share with no pace status", () => {
		const undated = readiness(goal([50, 50], false), verified("s1"), "2026-12-06");
		assert.deepEqual([undated.readyPct, undated.status, undated.expectedPct, undated.daysLeft], [50, null, null, null]);
		const past = readiness(goal([50, 50]), verified("s1"), "2026-12-12");
		assert.deepEqual([past.status, past.past, past.expectedPct], [null, true, null]);
	});

	it("orders Shaky: reopened first, then fewest clean solves per attempt, then heaviest", () => {
		const evidence = [
			row("s1", "2026-12-03"), // 1 clean of 1
			row("s2", "2026-12-03", "movedOn"), // 0 of 1, light
			row("s3", "2026-12-03", "movedOn"), // 0 of 1, heavy
			...verified("s4"), row("s4", "2026-12-03", "movedOn"), // reopened
		];
		const r = readiness(goal([40, 10, 30, 20]), evidence, "2026-12-03");
		assert.deepEqual(r.shaky.map((t) => t.skillId), ["s4", "s3", "s2", "s1"]);
	});

	it("says what a Shaky topic still needs", () => {
		const g = goal([40, 30, 30]);
		const evidence = [row("s1", "2026-12-03"), row("s2", "2026-12-03", "movedOn"), row("s3", "2026-12-02")];
		const hints = new Map(readiness(g, evidence, "2026-12-03").shaky.map((t) => [t.skillId, t.hint]));
		assert.equal(hints.get("s1"), "clean solve tomorrow to lock in");
		assert.equal(hints.get("s2"), "missed today · clean solve tomorrow");
		assert.equal(hints.get("s3"), "needs a clean first-try solve");
	});
});

describe("readinessGrowth (the +N% cue)", () => {
	it("reports either layer growing, Know it first", () => {
		assert.equal(readinessGrowth({ readyPct: 10, inProgressPct: 0 }, { readyPct: 10, inProgressPct: 3 }), "+3% in progress");
		assert.equal(readinessGrowth({ readyPct: 10, inProgressPct: 5 }, { readyPct: 15, inProgressPct: 0 }), "+5% ready");
		assert.equal(readinessGrowth({ readyPct: 10, inProgressPct: 5 }, { readyPct: 10, inProgressPct: 5 }), null);
		assert.equal(readinessGrowth({ readyPct: 10, inProgressPct: 5 }, { readyPct: 5, inProgressPct: 5 }), null);
	});
});

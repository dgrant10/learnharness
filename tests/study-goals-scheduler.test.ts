/**
 * Study Goals scheduling (pure): multi-course ranking, the 48-hour rule,
 * the 4 a.m. day boundary, missed days, past/undated goals, skips, pauses
 * and the daily budget. No disk, no model.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { serverNow } from "../src/server/clock.ts";
import {
	DEFAULT_STUDY_SETTINGS,
	STUDY_GOALS_SCHEMA_VERSION,
	buildToday,
	goalProgress,
	logicalDate,
	zonedEpoch,
	type StudyEvidence,
	type StudyGoal,
	type StudyGoalsRecord,
} from "../src/core/study-goals/index.ts";

const TZ = "America/Denver";
const at = (date: string, time: string) => zonedEpoch(date, time, TZ);

function goal(id: string, deadline: string | null, skills: Array<[string, number]>, extra: Partial<StudyGoal> = {}): StudyGoal {
	return {
		id, title: id.toUpperCase(), status: "active",
		deadline: deadline ? { date: deadline, tz: TZ } : null,
		format: { description: "", parts: [] },
		skills: skills.map(([sid, weight], order) => ({ id: sid, name: `${id}-${sid}`, weight, partLabels: [], evidence: [], order })),
		sourceIds: [], proposalKey: `pk-${id}`, mockTarget: 0.8, createdAt: "", confirmedAt: "",
		...extra,
	};
}

function record(goals: StudyGoal[], extra: Partial<StudyGoalsRecord> = {}): StudyGoalsRecord {
	return { version: STUDY_GOALS_SCHEMA_VERSION, settings: { ...DEFAULT_STUDY_SETTINGS }, sources: [], goals, activities: [], snoozes: [], historical: [], ...extra };
}

function ev(goalId: string, skillId: string, localDate: string, outcome: StudyEvidence["outcome"], over: Partial<StudyEvidence> = {}): StudyEvidence {
	return { attemptId: `c:${goalId}:${skillId}:${localDate}:${outcome}`, goalId, skillId, activityType: "practice", firstAttempt: true, aided: false, outcome, localDate, tz: TZ, recordedAt: `${localDate}T12:00:00.000Z`, ...over };
}

describe("day boundary (flashcards dayBounds semantics)", () => {
	it("rolls over at 4 a.m. local, not midnight", () => {
		assert.equal(logicalDate(at("2026-12-09", "03:59"), TZ), "2026-12-08");
		assert.equal(logicalDate(at("2026-12-09", "04:00"), TZ), "2026-12-09");
	});
	it("the Today queue changes at the rollover", () => {
		const r = record([goal("act", "2026-12-20", [["a", 50]])]);
		r.activities.push({ id: "x", goalId: "act", skillId: "a", type: "teach", chatId: "chat1", status: "open", minutes: 10, localDate: "2026-12-08", tz: TZ, launchedAt: "" });
		const before = buildToday(r, [], at("2026-12-09", "03:30"), TZ);
		assert.equal(before.localDate, "2026-12-08");
		assert.equal(before.usedMinutes, 10);
		assert.equal(before.upcoming.length, 0, "skill already launched today");
		const after = buildToday(r, [], at("2026-12-09", "04:30"), TZ);
		assert.equal(after.localDate, "2026-12-09");
		assert.equal(after.usedMinutes, 0);
		assert.deepEqual(after.upcoming.map((b) => [b.skillId, b.type]), [["a", "practice"]], "taught yesterday → practice today");
	});
});

describe("ranking across courses", () => {
	it("ranks by weight / days to deadline, one queue across exams", () => {
		const r = record([
			goal("far", "2026-12-28", [["big", 80]]), // 80 / 20 = 4
			goal("near", "2026-12-13", [["small", 30], ["tiny", 5]]), // 30/5 = 6, 5/5 = 1
		]);
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => `${b.goalId}:${b.skillId}`), ["near:small", "far:big", "near:tiny"]);
	});
	it("undated goals get no deadline boost (weight / 30)", () => {
		const r = record([goal("undated", null, [["u", 90]]), goal("dated", "2026-12-18", [["d", 40]])]); // 3 vs 4
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => b.goalId), ["dated", "undated"]);
		assert.equal(q.upcoming[1]!.deadlineAt, null);
	});
});

describe("48-hour rule", () => {
	it("exams within 48 h get a first block in deadline order, then normal ranking", () => {
		const r = record([
			goal("heavy", "2026-12-12", [["h", 100]]), // 100/4 = 25, outranks everything
			goal("soon2", "2026-12-10", [["s2", 1]], { deadline: { date: "2026-12-10", time: "08:00", tz: TZ } }), // 47 hours away
			goal("soon1", "2026-12-09", [["s1", 1]]), // within 48h, earlier
		]);
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => [b.goalId, b.reason]), [["soon1", "deadline48h"], ["soon2", "deadline48h"], ["heavy", "gap"]]);
	});
	it("a confirmed time overrides the date-only cutoff for the 48-hour rule", () => {
		const now = at("2026-12-08", "06:00");
		const dateOnly = record([goal("g", "2026-12-10", [["a", 1]]), goal("other", "2026-12-20", [["b", 100]])]);
		assert.equal(buildToday(dateOnly, [], now, TZ).upcoming[0]!.goalId, "other");
		const timed = record([goal("g", "2026-12-10", [["a", 1]], { deadline: { date: "2026-12-10", time: "05:00", tz: TZ } }), dateOnly.goals[1]!]);
		assert.deepEqual(buildToday(timed, [], now, TZ).upcoming.map((b) => [b.goalId, b.reason]), [["g", "deadline48h"], ["other", "gap"]]);
	});
	it("a goal already worked on today does not get a second first-block", () => {
		const r = record([goal("soon", "2026-12-09", [["a", 1], ["b", 1]]), goal("big", "2026-12-20", [["z", 100]])]);
		r.activities.push({ id: "x", goalId: "soon", skillId: "a", type: "teach", chatId: "c", status: "open", minutes: 10, localDate: "2026-12-08", tz: TZ, launchedAt: "" });
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.equal(q.upcoming[0]!.goalId, "big");
	});
});

describe("deadlines, pauses, skips and verified skills", () => {
	it("past exams leave Today", () => {
		const r = record([goal("past", "2026-12-07", [["a", 50]]), goal("live", "2026-12-20", [["b", 10]])]);
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => b.goalId), ["live"]);
	});
	it("a timed exam later today stays until it starts", () => {
		const r = record([goal("today", "2026-12-08", [["a", 50]], { deadline: { date: "2026-12-08", time: "18:00", tz: TZ } })]);
		assert.equal(buildToday(r, [], at("2026-12-08", "09:00"), TZ).upcoming[0]!.reason, "deadline48h");
		assert.equal(buildToday(r, [], at("2026-12-08", "18:01"), TZ).upcoming.length, 0);
	});
	it("paused goals are hidden", () => {
		const r = record([goal("p", "2026-12-20", [["a", 50]], { status: "paused" })]);
		assert.equal(buildToday(r, [], at("2026-12-08", "09:00"), TZ).upcoming.length, 0);
	});
	it("skip snoozes until tomorrow's logical day", () => {
		const r = record([goal("g", "2026-12-20", [["a", 50], ["b", 10]])], { snoozes: [{ goalId: "g", skillId: "a", untilLocalDate: "2026-12-09" }] });
		assert.deepEqual(buildToday(r, [], at("2026-12-08", "09:00"), TZ).upcoming.map((b) => b.skillId), ["b"]);
		assert.deepEqual(buildToday(r, [], at("2026-12-09", "09:00"), TZ).upcoming.map((b) => b.skillId), ["a", "b"]);
	});
	it("recently verified skills wait; reopened skills return as review", () => {
		const r = record([goal("g", "2026-12-20", [["a", 50]])]);
		const verified = [ev("g", "a", "2026-12-06", "movedOn"), ev("g", "a", "2026-12-07", "solved")];
		assert.equal(buildToday(r, verified, at("2026-12-08", "09:00"), TZ).upcoming.length, 0);
		const reopened = [...verified, ev("g", "a", "2026-12-08", "surrendered")];
		const q = buildToday(r, reopened, at("2026-12-08", "20:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => [b.type, b.reason]), [["practice", "review"]]);
	});
});

describe("budget and missed days", () => {
	it("fills 45 minutes with 10-minute blocks and one 5-minute block", () => {
		const r = record([goal("g", "2026-12-20", [["a", 30], ["b", 25], ["c", 20], ["d", 15], ["e", 10], ["f", 5]])]);
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.deepEqual(q.upcoming.map((b) => b.minutes), [10, 10, 10, 10, 5]);
		assert.equal(q.budgetMinutes, 45);
	});
	it("legacy open blocks retain recorded minutes", () => {
		const r = record([goal("g", "2026-12-20", [["a", 30], ["b", 25], ["c", 20], ["d", 15], ["e", 10]])]);
		for (const s of ["x1", "x2", "x3", "x4"]) r.activities.push({ id: s, goalId: "other", skillId: s, type: "practice", chatId: s, status: "open", minutes: 10, localDate: "2026-12-08", tz: TZ, launchedAt: "" });
		const q = buildToday(r, [], at("2026-12-08", "09:00"), TZ);
		assert.equal(q.usedMinutes, 40);
		assert.deepEqual(q.upcoming.map((b) => b.minutes), [5]);
	});
	it("missed days requeue: unfinished work returns, recomputed within today's budget", () => {
		const r = record([goal("g", "2026-12-14", [["a", 40], ["b", 30], ["c", 20], ["d", 10], ["e", 5]])]);
		const monday = buildToday(r, [], at("2026-12-07", "09:00"), TZ);
		// The learner did nothing Monday or Tuesday; Wednesday's queue still holds it all.
		const wednesday = buildToday(r, [], at("2026-12-09", "09:00"), TZ);
		assert.equal(wednesday.localDate, "2026-12-09");
		assert.deepEqual(wednesday.upcoming.map((b) => b.skillId), monday.upcoming.map((b) => b.skillId));
		assert.ok(wednesday.upcoming.reduce((n, b) => n + b.minutes, 0) <= 45);
		assert.ok(wednesday.upcoming.every((b) => b.id.startsWith("2026-12-09:")), "block ids are per logical day");
	});
});

describe("exam-day and spaced re-check timing", () => {
	const clock = (instant: string) => serverNow({ NODE_ENV: "test", LH_NOW: instant });

	it("keeps a date-only exam through the last millisecond of its DST transition day", () => {
		const g = goal("g", "2026-03-08", [["a", 100]]);
		const r = record([g]);
		const last = buildToday(r, [], clock("2026-03-09T05:59:59.999Z"), "UTC");
		assert.equal(last.upcoming[0]?.deadlineAt, clock("2026-03-09T06:00:00Z"));
		assert.equal(buildToday(r, [], clock("2026-03-09T06:00:00Z"), "UTC").upcoming.length, 0);
		assert.equal(buildToday(r, [], clock("2026-03-07T05:59:59.999Z"), TZ).upcoming[0]?.reason, "gap");
		assert.equal(buildToday(r, [], clock("2026-03-07T06:00:00Z"), TZ).upcoming[0]?.reason, "deadline48h");
	});

	it("returns two logical days after the latest clean solve, gets a deadline boost, and reopens on a miss", () => {
		const g = goal("g", "2026-12-14", [["a", 60], ["b", 20]]);
		const r = record([g]);
		const verified = [ev("g", "a", "2026-12-06", "movedOn"), ev("g", "a", "2026-12-08", "solved")];
		assert.deepEqual(buildToday(r, verified, clock("2026-12-10T10:59:59Z"), TZ).upcoming.map((block) => block.skillId), ["b"]);
		const due = buildToday(r, verified, clock("2026-12-10T11:00:00Z"), TZ).upcoming;
		assert.deepEqual(due.map((block) => [block.skillId, block.type, block.minutes]), [["b", "teach", 10], ["a", "practice", 5]]);
		const closer = buildToday(r, verified, clock("2026-12-12T08:00:00Z"), TZ).upcoming;
		assert.equal(closer[0]?.skillId, "a");
		assert.equal(closer[0]?.reason, "recheck");
		const cleanAgain = [...verified, ev("g", "a", "2026-12-12", "solved")];
		assert.ok(buildToday(r, cleanAgain, clock("2026-12-13T16:00:00Z"), TZ).upcoming.every((block) => block.skillId !== "a"));
		const missed = [...verified, ev("g", "a", "2026-12-12", "surrendered")];
		assert.equal(goalProgress(r, missed, g, clock("2026-12-13T16:00:00Z")).skills[0]?.status, "reopened");
	});
});

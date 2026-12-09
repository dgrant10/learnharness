/**
 * Study Goals evidence and verification (pure).
 *
 * firstAttempt rule (revised after second review): the conclude must be
 * the tutor's first reply after the learner's first submission. A learner
 * message after that submission, or an earlier separate tutor reply with
 * visible text, makes it false; text in the conclude's own reply does not.
 * Dismissed problems are false.
 * Verified = clean first-attempt unaided solve on a later local day than
 * the gap's opening; a later miss reopens; historical never verifies.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	concludedByDismissalPair,
	newProblemDismissedMarker,
	newThinkingMessage,
	newUserMessage,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { evidenceFromPracticeChat, skillProgress, zonedEpoch, type StudyEvidence } from "../src/core/study-goals/index.ts";

const TZ = "America/Denver";
const T0 = zonedEpoch("2026-12-08", "10:00", TZ);
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
let seq = 0;

function assistant(content: unknown[], ts: number): LhMessage {
	return { id: `m${++seq}`, role: "assistant", content, api: "faux", provider: "test", model: "t", usage, stopReason: "toolUse", timestamp: ts } as unknown as LhMessage;
}
function result(callId: string, name: string, ts: number, isError = false): LhMessage {
	return { id: `m${++seq}`, role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text: "ok" }], isError, timestamp: ts } as unknown as LhMessage;
}
const pose = (id: string, ts = T0): LhMessage[] => [
	assistant([{ type: "toolCall", id, name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "Compute NPV", mode: "recall", modelSolution: "…" } }], ts),
	result(id, PRACTICE_PROBLEM_TOOL, ts),
];
const conclude = (id: string, outcome: string, rung: string | null, ts = T0 + 60_000, before: unknown[] = []): LhMessage[] => [
	assistant([...before, { type: "toolCall", id, name: PRACTICE_CONCLUDE_TOOL, arguments: { outcome, verdict: "v", rung, missClass: null, retest: false } }], ts),
	result(id, PRACTICE_CONCLUDE_TOOL, ts),
];
const think = (problem: string, ts = T0 + 30_000): LhMessage => ({ ...newThinkingMessage(problem, "answer: 42"), timestamp: ts });
const activity = { goalId: "g", skillId: "npv", type: "practice" as const, tz: TZ };

describe("evidenceFromPracticeChat", () => {
	it("clean first answer: one submission then conclude → firstAttempt, unaided", () => {
		const msgs = [...pose("p1"), think("p1"), ...conclude("c1", "solved", null)];
		const [e] = evidenceFromPracticeChat("chat1", msgs, activity);
		assert.equal(e!.attemptId, "chat1:p1");
		assert.equal(e!.skillId, "npv", "skillId comes from the activity");
		assert.equal(e!.firstAttempt, true);
		assert.equal(e!.aided, false);
		assert.equal(e!.outcome, "solved");
		assert.equal(e!.localDate, "2026-12-08");
		assert.equal(e!.tz, TZ);
	});
	it("back-and-forth before conclude → firstAttempt false", () => {
		// An earlier, separate tutor reply with visible text.
		const replies = [...pose("p1"), think("p1"), assistant([{ type: "text", text: "Close — check the discount rate." }], T0 + 40_000), ...conclude("c1", "solved", null)];
		assert.equal(evidenceFromPracticeChat("c", replies, activity)[0]!.firstAttempt, false);
		// A second learner submission.
		const twoSends = [...pose("p1"), think("p1"), think("p1", T0 + 35_000), ...conclude("c1", "solved", null)];
		assert.equal(evidenceFromPracticeChat("c", twoSends, activity)[0]!.firstAttempt, false);
		// A learner message after the first submission.
		const learnerText = [...pose("p1"), think("p1"), newUserMessage("wait, is it annual?"), ...conclude("c1", "solved", null)];
		assert.equal(evidenceFromPracticeChat("c", learnerText, activity)[0]!.firstAttempt, false);
	});
	it("tutor text in the same reply as the conclude call keeps firstAttempt", () => {
		const verdictFirst = [...pose("p1"), think("p1"), ...conclude("c1", "solved", null, T0 + 60_000, [{ type: "text", text: "Nice work — that's exactly right." }])];
		assert.equal(evidenceFromPracticeChat("c", verdictFirst, activity)[0]!.firstAttempt, true);
	});
	it("a tool-only step before the conclude keeps firstAttempt; text before the submission does not count", () => {
		const toolStep = [...pose("p1"), think("p1"), assistant([{ type: "toolCall", id: "r1", name: "read", arguments: { path: "x" } }], T0 + 40_000), result("r1", "read", T0 + 40_000), ...conclude("c1", "solved", null)];
		assert.equal(evidenceFromPracticeChat("c", toolStep, activity)[0]!.firstAttempt, true);
		const hintBeforeAnswer = [...pose("p1"), assistant([{ type: "text", text: "Take your time." }], T0 + 10_000), think("p1"), ...conclude("c1", "solved", null)];
		assert.equal(evidenceFromPracticeChat("c", hintBeforeAnswer, activity)[0]!.firstAttempt, true);
	});
	it("no submission at all → firstAttempt false", () => {
		const msgs = [...pose("p1"), ...conclude("c1", "movedOn", null)];
		assert.equal(evidenceFromPracticeChat("c", msgs, activity)[0]!.firstAttempt, false);
	});
	it("dismissed problems are recorded as dismissed, firstAttempt false, once", () => {
		const dismissed = { ...newProblemDismissedMarker("p1"), timestamp: T0 + 40_000 };
		const msgs = [...pose("p1"), think("p1"), dismissed, ...concludedByDismissalPair("p1")];
		const rows = evidenceFromPracticeChat("c", msgs, activity);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.outcome, "dismissed");
		assert.equal(rows[0]!.firstAttempt, false);
	});
	it("aided = rung set or solvedWithHints", () => {
		assert.equal(evidenceFromPracticeChat("c", [...pose("p1"), think("p1"), ...conclude("c1", "solved", "R2")], activity)[0]!.aided, true);
		assert.equal(evidenceFromPracticeChat("c", [...pose("p1"), think("p1"), ...conclude("c1", "solvedWithHints", null)], activity)[0]!.aided, true);
	});
	it("errored poses and concludes record nothing; output is deterministic", () => {
		const errored = [assistant([{ type: "toolCall", id: "p0", name: PRACTICE_PROBLEM_TOOL, arguments: {} }], T0), result("p0", PRACTICE_PROBLEM_TOOL, T0, true)];
		const msgs = [...errored, ...pose("p1"), think("p1"), ...conclude("c1", "solved", null)];
		const a = evidenceFromPracticeChat("c", msgs, activity), b = evidenceFromPracticeChat("c", msgs, activity);
		assert.deepEqual(a, b);
		assert.deepEqual(a.map((e) => e.attemptId), ["c:p1"]);
	});
	it("uses the 4 a.m. rollover for localDate", () => {
		const late = zonedEpoch("2026-12-09", "02:00", TZ);
		const msgs = [...pose("p1", late), think("p1", late + 1), ...conclude("c1", "solved", null, late + 2)];
		assert.equal(evidenceFromPracticeChat("c", msgs, activity)[0]!.localDate, "2026-12-08");
	});
});

function row(localDate: string, outcome: StudyEvidence["outcome"], over: Partial<StudyEvidence> = {}): StudyEvidence {
	return { attemptId: `c:${localDate}:${outcome}:${Math.random()}`, goalId: "g", skillId: "s", activityType: "practice", firstAttempt: true, aided: false, outcome, localDate, tz: TZ, recordedAt: `${localDate}T12:00:00Z`, ...over };
}

describe("skillProgress (Verified)", () => {
	it("no evidence → gap; taught only → learning", () => {
		assert.equal(skillProgress("s", []).status, "gap");
		assert.equal(skillProgress("s", [], ["2026-12-07"]).status, "learning");
	});
	it("a clean solve on the same day the gap opened is not Verified", () => {
		assert.equal(skillProgress("s", [row("2026-12-08", "movedOn"), row("2026-12-08", "solved")]).status, "learning");
		assert.equal(skillProgress("s", [row("2026-12-08", "solved")]).status, "learning", "the first attempt opens the gap");
	});
	it("a clean solve on a later day after teaching is Verified", () => {
		assert.equal(skillProgress("s", [row("2026-12-09", "solved")], ["2026-12-08"]).status, "verified");
	});
	it("requires firstAttempt, solved and unaided", () => {
		const base = [row("2026-12-07", "movedOn")];
		assert.equal(skillProgress("s", [...base, row("2026-12-08", "solved", { firstAttempt: false })]).status, "learning");
		assert.equal(skillProgress("s", [...base, row("2026-12-08", "solved", { aided: true })]).status, "learning");
		assert.equal(skillProgress("s", [...base, row("2026-12-08", "solvedWithHints")]).status, "learning");
		assert.equal(skillProgress("s", [...base, row("2026-12-08", "solved")]).status, "verified");
	});
	it("a later miss reopens; re-verifying needs a later day than the miss", () => {
		const v = [row("2026-12-06", "movedOn"), row("2026-12-07", "solved")];
		assert.equal(skillProgress("s", [...v, row("2026-12-08", "surrendered")]).status, "reopened");
		const sameDay = [...v, row("2026-12-08", "surrendered", { recordedAt: "2026-12-08T10:00:00Z" }), row("2026-12-08", "solved", { recordedAt: "2026-12-08T11:00:00Z" })];
		assert.equal(skillProgress("s", sameDay).status, "reopened");
		assert.equal(skillProgress("s", [...v, row("2026-12-08", "surrendered"), row("2026-12-09", "solved")]).status, "verified");
	});
	it("a re-teach moves the anchor: Verified needs a later day than the latest teach", () => {
		const firstTry = [row("2026-12-06", "movedOn")];
		// Re-taught on 12-08: a clean solve on 12-08 does not verify, 12-09 does.
		assert.equal(skillProgress("s", [...firstTry, row("2026-12-08", "solved")], ["2026-12-05", "2026-12-08"]).status, "learning");
		assert.equal(skillProgress("s", [...firstTry, row("2026-12-09", "solved")], ["2026-12-05", "2026-12-08"]).status, "verified");
	});
	it("a re-teach after verification preserves it", () => {
		const verified = [row("2026-12-06", "movedOn"), row("2026-12-07", "solved")];
		assert.equal(skillProgress("s", verified, ["2026-12-05"]).status, "verified");
		assert.equal(skillProgress("s", verified, ["2026-12-05", "2026-12-08"]).status, "verified");
		assert.equal(skillProgress("s", [...verified, row("2026-12-08", "solved")], ["2026-12-05", "2026-12-08"]).status, "verified", "same day as the re-teach");
		assert.equal(skillProgress("s", [...verified, row("2026-12-09", "solved")], ["2026-12-05", "2026-12-08"]).status, "verified");
	});
	it("dismissals neither verify nor reopen", () => {
		const v = [row("2026-12-06", "movedOn"), row("2026-12-07", "solved")];
		assert.equal(skillProgress("s", [...v, row("2026-12-08", "dismissed", { firstAttempt: false })]).status, "verified");
	});
	it("historical evidence informs priority but never grants Verified", () => {
		const h = [row("2026-12-01", "movedOn", { historical: true }), row("2026-12-05", "solved", { historical: true })];
		const p = skillProgress("s", h);
		assert.equal(p.status, "learning");
		assert.equal(p.attempts, 2);
	});
});

describe("problem fingerprints", () => {
	const poseWith = (id: string, statement: string, ts = T0): LhMessage[] => [
		assistant([{ type: "toolCall", id, name: PRACTICE_PROBLEM_TOOL, arguments: { statement, mode: "recall", modelSolution: "…" } }], ts),
		result(id, PRACTICE_PROBLEM_TOOL, ts),
	];
	const solved = (id: string, statement: string, ts: number) =>
		evidenceFromPracticeChat(`chat-${id}`, [...poseWith(id, statement, ts), think(id, ts + 1), ...conclude(`c-${id}`, "solved", null, ts + 2)], activity)[0]!;
	const fp = (e: StudyEvidence, over: Partial<StudyEvidence>): StudyEvidence => ({ ...e, ...over });

	it("rows carry a v2 fingerprint and an unchecked skill label; spacing, case and markdown do not change it", () => {
		const a = solved("p1", "Compute the **NPV** of $-100, 60, 60$ at 10%.", T0);
		const b = solved("p2", "compute the NPV of  -100, 60, 60 at 10%.", T0 + 10);
		assert.equal(a.evidenceVersion, 2);
		assert.equal(a.skillCheck, "unchecked");
		assert.ok(a.fingerprint);
		assert.equal(a.fingerprint, b.fingerprint);
		assert.notEqual(a.fingerprint, solved("p3", "Compute the NPV of -100, 60, 70 at 10%.", T0).fingerprint, "operands and numbers still distinguish problems");
	});
	it("a pose with no usable statement yields a v2 row with no fingerprint", () => {
		const e = evidenceFromPracticeChat("c", [assistant([{ type: "toolCall", id: "p1", name: PRACTICE_PROBLEM_TOOL, arguments: { statement: "  ", mode: "recall", modelSolution: "x" } }], T0), result("p1", PRACTICE_PROBLEM_TOOL, T0), think("p1"), ...conclude("c1", "solved", null)], activity)[0]!;
		assert.equal(e.evidenceVersion, 2);
		assert.equal(e.fingerprint, undefined);
	});
	it("the same statement under a new id does not verify; a different statement on a later day does", () => {
		const miss = fp(row("2026-12-06", "movedOn"), { evidenceVersion: 2, fingerprint: "aaa", attemptId: "a" });
		const repeatDay1 = fp(row("2026-12-07", "solved"), { evidenceVersion: 2, fingerprint: "aaa", attemptId: "b" });
		assert.equal(skillProgress("s", [miss, repeatDay1]).status, "learning", "repeat of the problem that opened the gap");
		const different = fp(row("2026-12-08", "solved"), { evidenceVersion: 2, fingerprint: "bbb", attemptId: "c" });
		assert.equal(skillProgress("s", [miss, repeatDay1, different]).status, "verified");
		const repeatLater = fp(row("2026-12-09", "solved"), { evidenceVersion: 2, fingerprint: "aaa", attemptId: "d" });
		assert.equal(skillProgress("s", [miss, repeatLater]).status, "learning", "a later day does not make a repeat fresh");
	});
	it("a v2 row without a fingerprint is not fresh", () => {
		const miss = fp(row("2026-12-06", "movedOn"), { evidenceVersion: 2, fingerprint: "aaa" });
		const noPrint = fp(row("2026-12-08", "solved"), { evidenceVersion: 2 });
		assert.equal(skillProgress("s", [miss, noPrint]).status, "learning");
	});
	it("legacy rows keep the Verified they already granted", () => {
		const legacy = [row("2026-12-06", "movedOn"), row("2026-12-07", "solved")];
		assert.equal(skillProgress("s", legacy).status, "verified");
		const later = fp(row("2026-12-08", "dismissed", { firstAttempt: false }), { evidenceVersion: 2, fingerprint: "aaa" });
		assert.equal(skillProgress("s", [...legacy, later]).status, "verified");
	});
	it("a legacy row never counts as the fresh solve once v2 evidence exists", () => {
		const v2Miss = fp(row("2026-12-06", "movedOn"), { evidenceVersion: 2, fingerprint: "aaa" });
		const legacySolve = row("2026-12-08", "solved");
		assert.equal(skillProgress("s", [v2Miss, legacySolve]).status, "learning");
		const v2Fresh = fp(row("2026-12-09", "solved"), { evidenceVersion: 2, fingerprint: "bbb" });
		assert.equal(skillProgress("s", [v2Miss, legacySolve, v2Fresh]).status, "verified");
	});
});

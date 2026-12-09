/**
 * Second-review blockers for Study Goals (PR 4): private rehearsal key store,
 * one eligibility check, fail-closed public rehearsal text, re-check
 * provenance, same-day ordering, DST-gap midnight, charge rules and an
 * unreadable store. Isolated data profile; faux provider only.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-blockers-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { serverNow } = await import("../src/server/clock.ts");
const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService, StudyGoalsError } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");
const { isSensitivePath } = await import("../src/agent/tools/fs-shared.ts");
const { readTool } = await import("../src/agent/tools/read.ts");
const { grepTool } = await import("../src/agent/tools/grep.ts");
const native = await import("../src/core/native-messages.ts");
const core = await import("../src/core/study-goals/index.ts");
const { zonedEpoch, deadlineEpoch, skillProgress, evidenceFromPracticeChat } = core;
type PiEngine = import("../src/agent/models.ts").PiEngine;
type LhMessage = import("../src/core/native-messages.ts").LhMessage;
type StudyEvidence = import("../src/core/study-goals/index.ts").StudyEvidence;

const TZ = "America/Denver";
const testNow = () => serverNow({ NODE_ENV: "test", LH_NOW: "2026-12-10T16:00:00Z" });
const store = () => createStudyGoalsStore(STUDY_GOALS_DIR);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: unknown[], ts: number, stopReason = "stop") => ({ id: `a${ts}`, role: "assistant", content, api: "faux", provider: "t", model: "t", usage, stopReason, timestamp: ts }) as unknown as LhMessage;
const toolResult = (id: string, name: string, ts: number, details?: unknown) => ({ id: `r${ts}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: ts, ...(details ? { details } : {}) }) as unknown as LhMessage;

function proposalFor(sourceId: string) {
	const quote = (q: string) => [{ sourceId, quote: q }];
	return {
		title: "ACT 301 Final Exam", course: "ACT 301",
		date: { value: "2026-12-14", evidence: quote("exam") },
		format: {
			description: "Problems then multiple choice.",
			parts: [
				{ label: "Problems", points: 25, itemCount: 3, itemType: "problem", evidence: quote("exam") },
				{ label: "Multiple choice", points: 75, itemCount: 25, itemType: "multiple-choice", evidence: quote("exam") },
			],
		},
		skills: [
			{ key: "ch5", name: "Chapter 5 problems", weight: 40, partLabels: ["Problems"], evidence: quote("exam") },
			{ key: "excel", name: "Excel functions", weight: 60, partLabels: ["Multiple choice"], evidence: quote("exam") },
		],
	};
}

function fauxEngine(responses: Array<() => ReturnType<typeof fauxAssistantMessage>>): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}
const submit = (name: string, args: unknown, id = "t1") => () => fauxAssistantMessage([fauxToolCall(name, args as ToolCall["arguments"], { id })], { stopReason: "toolUse" });

function service(engine: PiEngine | null) {
	return createStudyGoalsService({
		store: store(),
		chats: { getChat: (id) => stores.chatStore.getChat(id), createChat: (t, k) => stores.chatStore.createChat(t, k), listChats: () => stores.chatStore.listChats(), stampSettings: () => {} },
		proposerEngine: async () => engine ?? { refused: new StudyGoalsError("no model", 503) },
		convertPdf: async () => ({ kind: "converted", text: "pdf text" }),
		resolveLearnerPath: (p) => path.resolve(p),
	});
}

/** A confirmed ACT goal over one eligible source. */
async function confirmedGoal(label: string) {
	const bytes = Buffer.from(`${label}: course scope with Excel NPV, IRR and PMT.`);
	const sourceId = sha(bytes);
	const svc = service(fauxEngine(Array.from({ length: 4 }, () => submit("submit_exam_proposal", proposalFor(sourceId)))));
	await svc.importFiles([{ name: `${label}.md`, bytes }], testNow());
	const { record } = await svc.propose([sourceId]);
	const { goal } = svc.confirm({ ...proposalFor(sourceId), proposalKey: record.key, deadline: { date: "2026-12-14", tz: TZ } }, testNow());
	return { svc, sourceId, goal };
}

type McItem = { skillId: string; question: string; choices: string[]; correctChoice: number; solution: string };
const SOLUTION = "PRIVATE REHEARSAL KEY EXPLANATION";
const mcItems = (skillId: string): McItem[] => Array.from({ length: 25 }, (_, i) => ({
	skillId, question: `Excel question ${i + 1}?`, choices: ["A", "B", "C", "D"], correctChoice: 0, solution: SOLUTION,
}));
const rehearsalEngine = (multipleChoice: unknown[]) => fauxEngine(Array.from({ length: 4 }, () => submit("submit_rehearsal", { multipleChoice, problems: [] })));

describe("blocker 1: rehearsal key store is behind the shared file-tool denial", () => {
	it("denies direct reads, traversal, symlink aliases and discovery", async () => {
		const { goal } = await confirmedGoal("keystore");
		store().writeRehearsal({
			id: "r1", goalId: goal.id, sourceIds: [], points: { multipleChoice: 75, problems: 0 }, items: [],
			keys: { q1: { correctChoice: 0, solution: "RAW_REHEARSAL_KEY_MARKER" } },
		} as never);
		const file = path.join(STUDY_GOALS_DIR, "rehearsals", `${goal.id}.json`);
		assert.ok(fs.existsSync(file));
		assert.equal(isSensitivePath(file), true);
		assert.equal(isSensitivePath(path.join(STUDY_GOALS_DIR, "rehearsals")), true);
		const denied = /Access denied: .* is a protected location/;
		await assert.rejects(readTool.execute!("s", { path: file }), denied);
		await assert.rejects(readTool.execute!("s", { path: path.join(STUDY_GOALS_DIR, "proposals", "..", "rehearsals", `${goal.id}.json`) }), denied);
		const alias = path.join(ROOT, "alias.json");
		fs.symlinkSync(file, alias);
		await assert.rejects(readTool.execute!("s", { path: alias }), denied);
		const dirAlias = path.join(ROOT, "dir-alias");
		fs.symlinkSync(path.join(STUDY_GOALS_DIR, "rehearsals"), dirAlias);
		await assert.rejects(readTool.execute!("s", { path: path.join(dirAlias, `${goal.id}.json`) }), denied);
		const found = await grepTool.execute!("s", { path: STUDY_GOALS_DIR, pattern: "RAW_REHEARSAL_KEY_MARKER" });
		assert.doesNotMatch(JSON.stringify(found), /RAW_REHEARSAL_KEY_MARKER/);
		assert.equal(isSensitivePath(path.join(STUDY_GOALS_DIR, "goals.json")), false);
	});
});

describe("blocker 2: one eligibility check everywhere", () => {
	it("treats answer-key names as ineligible without the flag, in proposal and cached reads", async () => {
		const { svc, sourceId } = await confirmedGoal("legacy");
		const key = "legacy-key";
		store().update((r) => { r.sources.push({ id: key, name: "Final-Solutions.md", kind: "markdown", bytes: 8, importedAt: "", textChars: 8 }); });
		store().writeSourceText(key, "key text");
		const { record } = await svc.propose([sourceId, key]);
		assert.deepEqual(record.sourceIds, [sourceId]);
		store().writeProposal({ ...record, key: "cached-with-key", sourceIds: [sourceId, key] });
		assert.equal(svc.readProposal("cached-with-key"), null);
		await assert.rejects(svc.propose([key]), /Include at least one source/);
	});

	it("never lets Include clear a recognized key, but allows other filename warnings", async () => {
		const svc = service(null);
		const intake = await svc.importFiles([
			{ name: "answer-key.md", bytes: Buffer.from("key one") },
			{ name: "Past Exam 2.md", bytes: Buffer.from("past exam two") },
		], testNow());
		const [keySource, past] = intake.sources;
		assert.equal(keySource!.excluded, true);
		assert.throws(() => svc.setSourceExcluded(keySource!.id, false), /Answer-key filenames are blocked/);
		assert.equal(store().read().sources.find((s) => s.id === keySource!.id)!.excluded, true);
		assert.equal(svc.setSourceExcluded(past!.id, false).excluded, false);
	});

	it("blocks launch and rehearsal for one goal when a source is excluded, keeps evidence, and re-confirms", async () => {
		const { svc, sourceId, goal } = await confirmedGoal("exclude-me");
		const other = await confirmedGoal("stays-eligible");
		store().appendEvidence([{ attemptId: "kept:1", goalId: goal.id, skillId: "s1", activityType: "practice", firstAttempt: true, aided: false, outcome: "solved", localDate: "2026-12-09", tz: TZ, recordedAt: "2026-12-09T15:00:00.000Z" } as StudyEvidence]);
		svc.launch({ goalId: goal.id, skillId: "s2", type: "practice" }, testNow(), TZ);
		const rehearsal = await service(rehearsalEngine(mcItems("s2"))).startRehearsal(goal.id, false);
		svc.setSourceExcluded(sourceId, true);
		const today = svc.today(testNow(), TZ);
		assert.equal(today.goals.find((g) => g.id === goal.id)!.scopeNeedsConfirmation, true);
		assert.ok(!today.queue.upcoming.some((b) => b.goalId === goal.id));
		assert.equal(today.goals.find((g) => g.id === other.goal.id)!.scopeNeedsConfirmation, undefined);
		assert.throws(() => svc.launch({ goalId: goal.id, skillId: "s2" }, testNow(), TZ), /Re-confirm/);
		await assert.rejects(svc.startRehearsal(goal.id, false), /Re-confirm/);
		await assert.rejects(svc.submitRehearsal(goal.id, rehearsal.id, {}, testNow()), /no longer available/);
		assert.ok(store().readEvidence().some((row) => row.attemptId === "kept:1"), "evidence is kept");
		assert.ok(svc.launch({ goalId: other.goal.id, skillId: "s2", type: "practice" }, testNow(), TZ), "other goals still launch");
		assert.throws(() => svc.updateGoal(goal.id, { ...proposalFor(sourceId), deadline: { date: "2026-12-14", tz: TZ } }), /new proposal/);
		// Re-confirm from a new eligible source of this goal.
		const bytes = Buffer.from("replacement notes with Excel NPV and IRR scope");
		const replacementId = sha(bytes);
		const fresh = service(fauxEngine([submit("submit_exam_proposal", proposalFor(replacementId))]));
		await fresh.importFiles([{ name: "replacement.md", bytes }], testNow());
		const { record } = await fresh.propose([replacementId]);
		assert.throws(() => svc.updateGoal(goal.id, { ...proposalFor(replacementId), proposalKey: record.key, deadline: { date: "2026-12-14", tz: TZ } }), /new proposal/, "a source outside the goal is refused");
		store().update((r) => { r.goals.find((g) => g.id === goal.id)!.sourceIds.push(replacementId); });
		const updated = svc.updateGoal(goal.id, { ...proposalFor(replacementId), skills: proposalFor(replacementId).skills.map((s, i) => ({ ...s, id: `s${i + 1}` })), proposalKey: record.key, deadline: { date: "2026-12-14", tz: TZ } });
		assert.equal(updated.scopeNeedsConfirmation, undefined);
		assert.deepEqual(updated.sourceIds, [replacementId]);
		assert.ok(svc.launch({ goalId: goal.id, skillId: "s2", type: "practice" }, testNow(), TZ));
		assert.ok(store().readEvidence().some((row) => row.attemptId === "kept:1"));
	});

	it("revalidates eligibility when resuming or submitting an unsubmitted rehearsal", async () => {
		const { svc, sourceId, goal } = await confirmedGoal("resume");
		const frozen = await service(rehearsalEngine(mcItems("s2"))).startRehearsal(goal.id, false);
		assert.deepEqual(await svc.startRehearsal(goal.id, false), frozen);
		store().update((r) => { r.sources.find((s) => s.id === sourceId)!.name = "resume-answer-key.md"; });
		await assert.rejects(svc.startRehearsal(goal.id, false), /Re-confirm/);
		const answers = Object.fromEntries(frozen.items.map((item) => [item.id, "0"]));
		await assert.rejects(svc.submitRehearsal(goal.id, frozen.id, answers, testNow()), /no longer available/);
	});
});

describe("blocker 3: generated public rehearsal text fails closed", () => {
	it("rejects a schema-valid response that embeds the solution or an answer label", async () => {
		const { goal } = await confirmedGoal("leak");
		const leaks: Array<(item: McItem) => McItem> = [
			(item) => ({ ...item, question: `${item.question} Worked solution: ${SOLUTION}` }),
			(item) => ({ ...item, question: `${item.question} Hint: ${SOLUTION.toLowerCase()}!` }),
			(item) => ({ ...item, choices: ["A", "B (correct answer)", "C", "D"] }),
			(item) => ({ ...item, choices: ["A", `B ${SOLUTION}`, "C", "D"] }),
			(item) => ({ ...item, question: `${item.question} The answer is A.` }),
		];
		for (const leak of leaks) {
			const items = mcItems("s2");
			items[7] = leak(items[7]!);
			await assert.rejects(service(rehearsalEngine(items)).startRehearsal(goal.id, false), Error);
			assert.equal(store().readRehearsal(goal.id), null, "nothing is stored");
		}
		const clean = await service(rehearsalEngine(mcItems("s2"))).startRehearsal(goal.id, false);
		assert.doesNotMatch(JSON.stringify(clean), /PRIVATE REHEARSAL KEY/);
	});
});

const row = (over: Partial<StudyEvidence>): StudyEvidence => ({
	attemptId: "a", goalId: "g", skillId: "s1", activityType: "practice", firstAttempt: true, aided: false, outcome: "solved",
	localDate: "2026-12-01", tz: TZ, recordedAt: "2026-12-01T16:00:00.000Z", ...over,
});

describe("blocker 4: re-check provenance and same-day ordering", () => {
	it("a re-check never grants Verified, even on a later day in the same chat", () => {
		const evidence = [
			row({ attemptId: "first", localDate: "2026-12-01" }),
			row({ attemptId: "verify", localDate: "2026-12-02", recordedAt: "2026-12-02T16:00:00.000Z" }),
			row({ attemptId: "recheck-miss", localDate: "2026-12-05", recordedAt: "2026-12-05T16:00:00.000Z", outcome: "movedOn", recheck: true }),
			row({ attemptId: "recheck-solve", localDate: "2026-12-06", recordedAt: "2026-12-06T16:00:00.000Z", recheck: true }),
		];
		assert.equal(skillProgress("s1", evidence.slice(0, 2)).status, "verified");
		assert.notEqual(skillProgress("s1", evidence.slice(0, 3)).status, "verified");
		assert.notEqual(skillProgress("s1", evidence).status, "verified");
		// The same solve as ordinary practice does verify, so provenance is what blocks it.
		assert.equal(skillProgress("s1", [...evidence.slice(0, 3), { ...evidence[3]!, recheck: undefined }]).status, "verified");
	});

	it("carries re-check provenance from the activity into extracted evidence", () => {
		const messages = [
			assistant([{ type: "toolCall", id: "p1", name: native.PRACTICE_PROBLEM_TOOL, arguments: { statement: "?", mode: "recall", modelSolution: "!" } }], 1_000, "toolUse"),
			toolResult("p1", native.PRACTICE_PROBLEM_TOOL, 1_000),
			{ ...native.newThinkingMessage("p1", "answer"), timestamp: 2_000 },
			assistant([{ type: "toolCall", id: "c1", name: native.PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved", verdict: "ok", rung: null, missClass: null, retest: false } }], 3_000, "toolUse"),
			toolResult("c1", native.PRACTICE_CONCLUDE_TOOL, 3_000),
		];
		const rows = evidenceFromPracticeChat("chat", messages, { goalId: "g", skillId: "s1", type: "practice", tz: TZ, recheck: true });
		assert.ok(rows.length > 0 && rows.every((r) => r.recheck === true));
		assert.ok(evidenceFromPracticeChat("chat", messages, { goalId: "g", skillId: "s1", type: "practice", tz: TZ }).every((r) => r.recheck === undefined));
	});

	it("a later same-day teach cannot erase a morning verify, and an earlier one still anchors", () => {
		const evidence = [
			row({ attemptId: "first", localDate: "2026-12-01" }),
			row({ attemptId: "morning-verify", localDate: "2026-12-02", recordedAt: "2026-12-02T15:00:00.000Z" }),
		];
		const teach = (launchedAt: string) => [{ localDate: "2026-12-02", launchedAt }];
		assert.equal(skillProgress("s1", evidence, teach("2026-12-02T20:00:00.000Z")).status, "verified");
		assert.notEqual(skillProgress("s1", evidence, teach("2026-12-02T10:00:00.000Z")).status, "verified");
	});
});

describe("blocker 5: a nonexistent midnight resolves forward", () => {
	it("Asia/Beirut 2026-03-28 date-only ends at 01:00 local on 29 March", () => {
		const beirut = "Asia/Beirut";
		const firstInstant = Date.UTC(2026, 2, 28, 22, 0); // 01:00 EEST on 2026-03-29
		assert.equal(zonedEpoch("2026-03-28", undefined, beirut), firstInstant);
		assert.equal(deadlineEpoch({ deadline: { date: "2026-03-28", tz: beirut } }), firstInstant);
		assert.equal(zonedEpoch("2026-03-29", "00:30", beirut), Date.UTC(2026, 2, 28, 22, 30));
		// Existing midnights are unchanged, including both Denver transition dates.
		assert.equal(zonedEpoch("2026-03-08", undefined, TZ), Date.UTC(2026, 2, 9, 6, 0));
		assert.equal(zonedEpoch("2026-11-01", undefined, TZ), Date.UTC(2026, 10, 2, 7, 0));
		assert.equal(zonedEpoch("2026-03-08", "02:30", TZ), Date.UTC(2026, 2, 8, 9, 30));
	});
});

describe("blocker 6: a block is charged only for a recorded answer", () => {
	it("a clarification-only exit releases the block; a recorded answer charges once", async () => {
		const { svc, goal } = await confirmedGoal("charge");
		const now = testNow();
		const used = () => svc.today(now, TZ).queue.usedMinutes;
		const before = used();
		const teach = svc.launch({ goalId: goal.id, skillId: "s1", type: "teach" }, now, TZ);
		assert.equal(teach.activity.type, "teach");
		stores.chatStore.saveMessages(teach.chatId, [
			native.newUserMessage(teach.openingText), assistant([{ type: "text", text: "Here is the idea." }], 1),
			native.newUserMessage("Can you clarify the second step?"), assistant([{ type: "text", text: "Sure." }], 2),
		]);
		assert.equal(used(), before, "clarification does not charge");
		assert.equal(svc.leaveChat(teach.chatId, false, now, TZ), null);
		assert.equal(svc.studyChat(teach.chatId), false, "the uncharged block is released");
		assert.equal(used(), before);
		const again = svc.launch({ goalId: goal.id, skillId: "s1", type: "teach" }, now, TZ);
		stores.chatStore.saveMessages(again.chatId, [
			native.newUserMessage(again.openingText),
			assistant([{ type: "toolCall", id: "quiz1", name: "quiz", arguments: {} }], 3, "toolUse"),
			toolResult("quiz1", "quiz", 4, { kind: "quiz", questionText: "?", dontKnow: false, answers: ["a"], answeredAt: new Date(4).toISOString() }),
		]);
		assert.equal(used(), before + again.activity.minutes);
		assert.equal(used(), before + again.activity.minutes, "idempotent");
	});
});

describe("blocker 7: ordinary chats render when the study store is unreadable", () => {
	it("studyChat returns false for a malformed or newer goals file", () => {
		const svc = service(null);
		const goalsFile = path.join(STUDY_GOALS_DIR, "goals.json");
		fs.mkdirSync(STUDY_GOALS_DIR, { recursive: true });
		const saved = fs.existsSync(goalsFile) ? fs.readFileSync(goalsFile) : null;
		try {
			fs.writeFileSync(goalsFile, "{ not json");
			assert.equal(svc.studyChat("any-chat"), false);
			fs.writeFileSync(goalsFile, JSON.stringify({ version: 999 }));
			assert.equal(svc.studyChat("any-chat"), false);
		} finally {
			if (saved) fs.writeFileSync(goalsFile, saved); else fs.rmSync(goalsFile, { force: true });
		}
	});
});

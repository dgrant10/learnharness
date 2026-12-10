/**
 * Study Goals service, end to end over an ISOLATED data profile
 * (LH_DATA_DIR set before any config-loading import) with a faux provider:
 * no vendor model calls. Covers the ACT 301 acceptance fixture, repeated
 * import dedupe and proposal caching, crash/resume of a launch, fixed-kind
 * chats, first-attempt evidence, evidence surviving chat deletion, Canvas
 * Study intake (answer keys skipped), and the multi-course 48-hour rule.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-goals-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { serverNow } = await import("../src/server/clock.ts");
const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService, createEvidenceHooks, StudyGoalsError } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { deleteChatSession } = await import("../src/server/chats.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");
const native = await import("../src/core/native-messages.ts");
const { zonedEpoch, logicalDate } = await import("../src/core/study-goals/index.ts");
type PiEngine = import("../src/agent/models.ts").PiEngine;
type LhMessage = import("../src/core/native-messages.ts").LhMessage;

const TZ = "America/Denver";
const at = (date: string, time: string) => zonedEpoch(date, time, TZ);
const ACT_BYTES = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "study-goals", "act301-final.md"));
const ACT_ID = createHash("sha256").update(ACT_BYTES).digest("hex");

function actProposal(sourceId: string) {
	const quote = (q: string) => [{ sourceId, quote: q }];
	return {
		title: "ACT 301 Final Exam", course: "ACT 301",
		date: { value: "2026-12-14", evidence: quote("The final exam is on Sunday, December 14, 2026") },
		format: {
			description: "Three problems from Chapters 5 and 7, then 25 cumulative multiple-choice questions.",
			parts: [
				{ label: "Problems", points: 25, itemCount: 3, itemType: "problem", evidence: quote("Part 1 — Problems (25 points): 3 problems drawn from Chapter 5 and Chapter 7.") },
				{ label: "Multiple choice", points: 75, itemCount: 25, itemType: "multiple-choice", evidence: quote("Part 2 — Multiple choice (75 points): 25 multiple-choice questions, cumulative") },
			],
		},
		skills: [
			{ key: "ch5", name: "Chapter 5 problems", weight: 12.5, partLabels: ["Problems"], evidence: quote("3 problems drawn from Chapter 5 and Chapter 7") },
			{ key: "ch7", name: "Chapter 7 problems", weight: 12.5, partLabels: ["Problems"], evidence: [] },
			{ key: "cumulative", name: "Cumulative concepts", weight: 60, partLabels: ["Multiple choice"], evidence: [] },
			{ key: "excel", name: "Excel functions (NPV, IRR, PMT)", weight: 15, partLabels: ["Multiple choice"], evidence: quote("including Excel functions (NPV, IRR, PMT)") },
		],
	};
}

/** A faux engine that submits the given proposal, counting model calls. */
function proposer(proposal: unknown) {
	const calls = { n: 0 };
	const faux = createFauxCore({});
	faux.setResponses(Array.from({ length: 5 }, () => () => {
		calls.n++;
		return fauxAssistantMessage([fauxToolCall("submit_exam_proposal", proposal as ToolCall["arguments"], { id: `sub-${calls.n}` })], { stopReason: "toolUse" });
	}));
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, calls };
}

function service(engine: PiEngine | null, overrides: { createChat?: (title: string, kind?: "practice") => { id: string; title: string } } = {}) {
	return createStudyGoalsService({
		store: createStudyGoalsStore(STUDY_GOALS_DIR),
		chats: {
			getChat: (id) => stores.chatStore.getChat(id),
			createChat: overrides.createChat ?? ((title, kind) => stores.chatStore.createChat(title, kind)),
			listChats: () => stores.chatStore.listChats(),
			stampSettings: () => {},
		},
		proposerEngine: async () => engine ?? { refused: new StudyGoalsError("no cheap model", 503, "models_not_configured") },
		convertPdf: async () => ({ kind: "converted", text: "pdf text" }),
		resolveLearnerPath: (p) => {
			const abs = path.resolve(p);
			if (!abs.startsWith(ROOT)) throw new Error("Outside allowed folders");
			return abs;
		},
	});
}

// ── practice transcript helpers ──
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
let seq = 0;
const asst = (content: unknown[], ts: number) => ({ id: `sg${++seq}`, role: "assistant", content, api: "faux", provider: "test", model: "t", usage, stopReason: "toolUse", timestamp: ts }) as unknown as LhMessage;
const ack = (id: string, name: string, ts: number) => ({ id: `sg${++seq}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: ts }) as unknown as LhMessage;
function solvedProblem(problemId: string, ts: number, outcome = "solved"): LhMessage[] {
	return [
		asst([{ type: "toolCall", id: problemId, name: native.PRACTICE_PROBLEM_TOOL, arguments: { statement: `Problem ${problemId}`, mode: "recall", modelSolution: "!" } }], ts),
		ack(problemId, native.PRACTICE_PROBLEM_TOOL, ts),
		{ ...native.newThinkingMessage(problemId, "my answer"), timestamp: ts + 1000 },
		asst([{ type: "toolCall", id: `c_${problemId}`, name: native.PRACTICE_CONCLUDE_TOOL, arguments: { outcome, verdict: "ok", rung: null, missClass: null, retest: false } }], ts + 2000),
		ack(`c_${problemId}`, native.PRACTICE_CONCLUDE_TOOL, ts + 2000),
	];
}

describe("ACT 301 acceptance: import → propose → confirm → Today", () => {
	const { engine, calls } = proposer(actProposal(ACT_ID));
	const svc = service(engine);
	let goalId = "";

	it("imports the exam info and proposes date, format, weights and skills with evidence", async () => {
		const intake = await svc.importFiles([{ name: "act301-final.md", bytes: ACT_BYTES }], at("2026-12-08", "09:00"));
		assert.equal(intake.sources.length, 1);
		assert.equal(intake.sources[0]!.id, ACT_ID);
		const { record, cached } = await svc.propose([ACT_ID]);
		assert.equal(cached, false);
		assert.equal(calls.n, 1);
		const p = record.proposal;
		assert.equal(p.date?.value, "2026-12-14");
		assert.deepEqual(p.format.parts.map((x) => [x.label, x.points, x.itemCount]), [["Problems", 25, 3], ["Multiple choice", 75, 25]]);
		assert.equal(p.skills.reduce((n, s) => n + s.weight, 0), 100);
		assert.ok(p.skills.find((s) => s.key === "excel"), "Excel is a skill");
		assert.equal(p.date!.evidence[0]!.sourceId, ACT_ID);
	});

	it("repeated import dedupes the source and reuses the cached proposal (no second model call)", async () => {
		const again = await svc.importFiles([{ name: "renamed copy.md", bytes: ACT_BYTES }]);
		assert.equal(again.sources[0]!.id, ACT_ID);
		assert.equal(again.sources[0]!.name, "act301-final.md", "first import's record is kept");
		const restarted = service(engine); // a new process over the same profile
		assert.equal((await restarted.propose([ACT_ID])).cached, true);
		assert.equal(calls.n, 1);
		assert.equal(createStudyGoalsStore(STUDY_GOALS_DIR).read().sources.length, 1);
	});

	it("confirms the proposal into a dated goal; confirming twice returns the same goal", async () => {
		const { record } = await svc.propose([ACT_ID]);
		const body = { proposalKey: record.key, title: record.proposal.title, course: "ACT 301", deadline: { date: "2026-12-14", tz: TZ }, format: record.proposal.format, skills: record.proposal.skills };
		const first = svc.confirm(body);
		assert.equal(first.duplicate, false);
		assert.equal(first.goal.skills.length, 4);
		assert.deepEqual(first.goal.skills.map((s) => s.id), ["s1", "s2", "s3", "s4"]);
		const second = svc.confirm(body);
		assert.equal(second.duplicate, true);
		assert.equal(second.goal.id, first.goal.id);
		goalId = first.goal.id;
	});

	it("builds a budgeted Today queue: 45 min, heaviest skills first", () => {
		const view = svc.today(at("2026-12-08", "09:00"), TZ);
		assert.equal(view.queue.budgetMinutes, 45);
		assert.deepEqual(view.queue.upcoming.map((b) => [b.skillId, b.type, b.minutes]), [["s3", "practice", 10], ["s4", "practice", 10], ["s1", "teach", 10], ["s2", "teach", 10]]);
		assert.equal(view.progress[0]!.verified, 0);
		assert.equal(view.goals[0]!.mockTarget, 0.8);
	});

	it("an undated second course joins the same queue without a deadline boost", async () => {
		const notes = new TextEncoder().encode("# Stats 204 notes\nRegression.");
		const id = (await svc.importFiles([{ name: "stats.md", bytes: notes }])).sources[0]!.id;
		const statsEngine = proposer({ title: "Stats midterm", date: null, format: { description: "", parts: [] }, skills: [{ key: "reg", name: "Regression", weight: 100, partLabels: [], evidence: [] }] });
		const statsSvc = service(statsEngine.engine);
		const { record } = await statsSvc.propose([id]);
		assert.equal(record.proposal.date, null, "no date found → none guessed");
		statsSvc.confirm({ proposalKey: record.key, title: "Stats midterm", deadline: null, format: record.proposal.format, skills: record.proposal.skills });
		const q = svc.today(at("2026-12-08", "09:00"), TZ).queue;
		// ACT s3 = 60/6 = 10; Stats = 100/30 = 3.3; ACT s4 = 15/6 = 2.5
		assert.deepEqual(q.upcoming.slice(0, 3).map((b) => `${b.goalId === goalId ? "act" : "stats"}:${b.skillId}`), ["act:s3", "stats:s1", "act:s4"]);
		// The day before: ACT is within 48 h → its top block first.
		const near = svc.today(at("2026-12-13", "09:00"), TZ).queue;
		assert.equal(near.upcoming[0]!.goalId, goalId);
		assert.equal(near.upcoming[0]!.reason, "deadline48h");
		// After the exam, ACT leaves Today.
		const afterExam = svc.today(at("2026-12-15", "00:00"), TZ).queue;
		assert.ok(afterExam.upcoming.every((b) => b.goalId !== goalId));
	});

	it("launch opens one fixed-kind chat per block, with the opening text; relaunch resumes it", () => {
		const now = at("2026-12-08", "09:05");
		const teach = svc.launch({ goalId, skillId: "s1" }, now, TZ);
		assert.equal(teach.created, true);
		assert.equal(teach.activity.type, "teach");
		assert.equal(stores.chatStore.getChat(teach.chatId)?.kind, undefined, "teach chats keep the absent kind");
		assert.match(teach.openingText, /Teach me: Chapter 5 problems/);
		assert.match(teach.openingText, /13% of the exam/);
		const practice = svc.launch({ goalId, skillId: "s4", type: "practice" }, now, TZ);
		assert.equal(stores.chatStore.getChat(practice.chatId)?.kind, "practice");
		assert.equal(practice.activity.id, `2026-12-08:${goalId}:s4:practice`);
		const again = svc.launch({ goalId, skillId: "s1" }, now, TZ);
		assert.equal(again.created, false);
		assert.equal(again.chatId, teach.chatId);
		assert.equal(again.needsOpening, true, "empty chat still needs its opening message");
		const view = svc.today(now, TZ);
		assert.equal(view.queue.usedMinutes, 0);
		assert.equal(view.queue.done.length, 2);
	});

	it("skip snoozes a block to tomorrow", () => {
		const now = at("2026-12-08", "09:10");
		svc.skip(goalId, "s1", now, TZ);
		assert.ok(svc.today(now, TZ).queue.upcoming.every((b) => !(b.goalId === goalId && b.skillId === "s1")));
		assert.ok(svc.today(at("2026-12-09", "09:00"), TZ).queue.upcoming.some((b) => b.goalId === goalId && b.skillId === "s1"));
	});

	it("pause hides a goal from Today", () => {
		svc.setGoalStatus(goalId, "paused");
		assert.ok(svc.today(at("2026-12-08", "09:15"), TZ).queue.upcoming.every((b) => b.goalId !== goalId));
		svc.setGoalStatus(goalId, "active");
	});

	it("first-attempt evidence: practice attempts become evidence; Verified needs a later day; survives chat deletion", async () => {
		const day1 = svc.launch({ goalId, skillId: "s2", type: "practice" }, at("2026-12-08", "10:00"), TZ);
		stores.chatStore.saveMessages(day1.chatId, solvedProblem("p1", at("2026-12-08", "10:05"), "movedOn"));
		const recorded = svc.reconcileChat(day1.chatId);
		assert.equal(recorded.length, 1);
		assert.equal(recorded[0]!.attemptId, `${day1.chatId}:p1`);
		assert.equal(recorded[0]!.skillId, "s2");
		assert.equal(svc.reconcileChat(day1.chatId).length, 0, "idempotent");
		const day2 = svc.launch({ goalId, skillId: "s2", type: "practice" }, at("2026-12-09", "10:00"), TZ);
		stores.chatStore.saveMessages(day2.chatId, solvedProblem("p2", at("2026-12-09", "10:05")));
		// The production pre-delete hook (same profile) captures before deletion.
		const outcome = await deleteChatSession(day2.chatId, "preserve-graph");
		assert.equal(outcome.ok, true);
		assert.equal(stores.chatStore.getChat(day2.chatId), null);
		const evidence = createStudyGoalsStore(STUDY_GOALS_DIR).readEvidence();
		assert.ok(evidence.some((e) => e.attemptId === `${day2.chatId}:p2` && e.firstAttempt && e.outcome === "solved"));
		const view = svc.today(at("2026-12-09", "11:00"), TZ);
		const progress = view.progress.find((p) => p.goalId === goalId)!;
		assert.equal(progress.skills.find((s) => s.skillId === "s2")!.status, "verified");
		assert.equal(progress.verifiedWeight, 12.5);
		const header = svc.chatReadiness(day1.chatId, at("2026-12-09", "11:00"), TZ)!;
		assert.equal(header.goal.id, goalId);
		assert.equal(header.progress.verifiedWeight, 12.5);
		assert.equal(svc.chatReadiness("not-a-study-chat", at("2026-12-09", "11:00"), TZ), null);
	});

	it("historical mapping informs priority but never Verified", () => {
		const old = stores.chatStore.createChat("Old practice", "practice");
		stores.chatStore.saveMessages(old.id, [...solvedProblem("h1", at("2026-12-01", "10:00"), "movedOn"), ...solvedProblem("h2", at("2026-12-05", "10:00"))]);
		const rows = svc.mapHistorical(old.id, goalId, "s4");
		assert.equal(rows.length, 2);
		assert.ok(rows.every((r) => r.historical));
		const s4 = svc.today(at("2026-12-09", "11:00"), TZ).progress.find((p) => p.goalId === goalId)!.skills.find((s) => s.skillId === "s4")!;
		assert.notEqual(s4.status, "verified");
	});
});

describe("crash/resume", () => {
	it("a crash between activity write and chat creation resumes on relaunch without duplicates", async () => {
		const bytes = new TextEncoder().encode("Econ final Dec 20. 100 points: supply and demand.");
		const p = proposer({ title: "Econ final", date: { value: "2026-12-20", evidence: [] }, format: { description: "", parts: [] }, skills: [{ key: "sd", name: "Supply and demand", weight: 100, partLabels: [], evidence: [] }] });
		let crash = true;
		const crashing = service(p.engine, {
			createChat: (title, kind) => {
				if (crash) throw new Error("simulated crash");
				return stores.chatStore.createChat(title, kind);
			},
		});
		const id = (await crashing.importFiles([{ name: "econ.md", bytes }])).sources[0]!.id;
		const { record } = await crashing.propose([id]);
		const { goal } = crashing.confirm({ proposalKey: record.key, title: "Econ final", deadline: { date: "2026-12-20", tz: TZ }, format: record.proposal.format, skills: record.proposal.skills });
		const now = at("2026-12-08", "12:00");
		assert.throws(() => crashing.launch({ goalId: goal.id, skillId: "s1" }, now, TZ), /simulated crash/);
		const left = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.filter((a) => a.goalId === goal.id);
		assert.equal(left.length, 1);
		assert.equal(left[0]!.status, "launching");
		assert.equal(left[0]!.chatId, undefined);
		crash = false;
		const resumed = service(p.engine).launch({ goalId: goal.id, skillId: "s1" }, now, TZ); // after restart
		assert.equal(resumed.created, true);
		const after = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.filter((a) => a.goalId === goal.id);
		assert.equal(after.length, 1);
		assert.equal(after[0]!.status, "open");
		assert.equal(after[0]!.chatId, resumed.chatId);
	});

	it("goals.json is replaced atomically and newer versions are refused", () => {
		const dir = fs.mkdtempSync(path.join(ROOT, "v-"));
		const store = createStudyGoalsStore(dir);
		store.update((r) => { r.settings.dailyMinutes = 30; });
		assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "goals.json"), "utf-8")).version, 2);
		assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".tmp-")), [], "no temp files left");
		fs.writeFileSync(path.join(dir, "goals.json"), JSON.stringify({ version: 99 }));
		assert.throws(() => store.read(), /newer LearnHarness/);
	});
});

describe("Canvas Study intake", () => {
	it("reads EXAM_BRIEF.md and scoped files, skipping answer keys", async () => {
		const exam = path.join(ROOT, "canvas", "ACT301", "_exams", "final");
		fs.mkdirSync(path.join(exam, "files", "_Answer-Keys"), { recursive: true });
		const write = (rel: string, text: string) => { fs.writeFileSync(path.join(exam, rel), text); return path.join(exam, rel); };
		write("EXAM_BRIEF.md", "# Final\nChapters 5 and 7.");
		const notes = write("files/ch5.md", "Chapter 5 notes");
		write("files/ch7.docx", "binary");
		const ch7md = write("files/ch7.docx.md", "Chapter 7 notes");
		const flagged = write("files/solutions-flagged.md", "ANSWER: 42");
		const quarantined = write("files/_Answer-Keys/sol.md", "ANSWER: 7");
		const stringFlag = write("files/key-string-flag.md", "ANSWER: 9");
		const link = path.join(exam, "files", "innocent-notes.md");
		fs.symlinkSync(quarantined, link); // recorded path looks fine; the real path is an answer key
		const outside = path.join(os.tmpdir(), "not-allowed.md");
		fs.writeFileSync(path.join(exam, "exam-manifest.json"), JSON.stringify({
			schemaVersion: 1,
			course: { id: 1, courseCode: "ACT301", name: "Accounting", term: null, courseDir: "" },
			exam: { id: "e1", slug: "final", title: "Final Exam", dueAt: "2026-12-14T15:00:00Z", pointsPossible: 100 },
			files: [
				{ id: 1, name: "ch5.md", localPath: notes, companionMarkdownPath: null },
				{ id: 2, name: "ch7.docx", localPath: path.join(exam, "files/ch7.docx"), companionMarkdownPath: ch7md },
				{ id: 3, name: "solutions-flagged.md", localPath: flagged, answerKey: true },
				{ id: 4, name: "sol.md", localPath: quarantined },
				{ id: 6, name: "key-string-flag.md", localPath: stringFlag, answerKey: "true" },
				{ id: 7, name: "innocent-notes.md", localPath: link },
				{ id: 5, name: "outside.md", localPath: outside },
			],
			pages: [],
		}));
		const svc = service(null);
		const result = await svc.importCanvas(exam, TZ);
		assert.deepEqual(result.sources.map((s) => s.name), ["EXAM_BRIEF.md", "ch5.md", "ch7.docx"]);
		assert.equal(result.canvas?.skippedAnswerKeys, 4, "flagged, _answer-keys path, answerKey \"true\", and a symlink into _answer-keys");
		assert.deepEqual(result.refused.map((r) => r.name), ["outside.md"], "file-access refusals are reported, not read");
		const store = createStudyGoalsStore(STUDY_GOALS_DIR);
		const brief = result.sources.find((s) => s.kind === "canvas-brief")!;
		assert.match(store.readSourceText(brief.id)!, /Due \(Canvas\): 2026-12-14 08:00 America\/Denver \(manifest: 2026-12-14T15:00:00Z\)/);
		for (const s of result.sources) assert.doesNotMatch(store.readSourceText(s.id)!, /ANSWER/);
	});

	it("refuses folders outside file access and missing manifests", async () => {
		const svc = service(null);
		await assert.rejects(svc.importCanvas(os.homedir()), (e: Error & { status?: number }) => e.status === 403);
		const empty = fs.mkdtempSync(path.join(ROOT, "empty-"));
		await assert.rejects(svc.importCanvas(empty), /exam-manifest\.json/);
	});

	it("proposal without a configured cheap model refuses with 503", async () => {
		const svc = service(null);
		const id = (await svc.importFiles([{ name: "x.txt", bytes: new TextEncoder().encode("unique text for refusal") }])).sources[0]!.id;
		await assert.rejects(svc.propose([id]), (e: Error & { status?: number }) => e.status === 503);
	});
});

describe("review fixes: hooks, deletion, time zones", () => {
	function countingService() {
		const store = createStudyGoalsStore(STUDY_GOALS_DIR);
		let reads = 0;
		const counted = { ...store, read: () => { reads++; return store.read(); } };
		const svc = createStudyGoalsService({
			store: counted,
			chats: { getChat: (id) => stores.chatStore.getChat(id), createChat: (t, k) => stores.chatStore.createChat(t, k), listChats: () => stores.chatStore.listChats(), stampSettings: () => {} },
			proposerEngine: async () => ({ refused: new StudyGoalsError("none", 503) }),
			convertPdf: async () => ({ kind: "unreadable" }),
			resolveLearnerPath: (p) => p,
		});
		return { svc, reads: () => reads };
	}

	it("the settle hook returns early for unlinked chats without reading goals.json", () => {
		const { svc, reads } = countingService();
		const hooks = createEvidenceHooks(() => svc, () => {});
		hooks.afterSettle("chat_not_linked_1"); // builds the in-memory index once (may read)
		const after = reads();
		for (let i = 0; i < 20; i++) hooks.afterSettle(`chat_not_linked_${i}`);
		assert.equal(reads(), after, "no goals.json reads for unlinked chats once the index exists");
		assert.equal(svc.isLinked("chat_not_linked_1"), false);
	});

	it("the index is invalidated by store writes, so a newly launched chat is linked", () => {
		const { svc } = countingService();
		const goal = createStudyGoalsStore(STUDY_GOALS_DIR).read().goals[0]!;
		const launched = svc.launch({ goalId: goal.id, skillId: goal.skills[0]!.id, type: "practice" }, at("2026-12-10", "09:00"), TZ);
		assert.equal(svc.isLinked(launched.chatId), true);
		// Another store instance for the same directory sees it too (shared per-directory index).
		assert.equal(createStudyGoalsStore(STUDY_GOALS_DIR).linkedChatIds().has(launched.chatId), true);
	});

	it("logs a given capture failure once", () => {
		const logs: unknown[][] = [];
		const failing = { isLinked: () => true, reconcileChat: () => { throw new Error("disk full"); } };
		const hooks = createEvidenceHooks(() => failing, (...args) => logs.push(args));
		for (let i = 0; i < 5; i++) hooks.afterSettle(`c${i}`);
		assert.equal(logs.length, 1);
		failing.reconcileChat = () => { throw new Error("permission denied"); };
		hooks.afterSettle("c9");
		assert.equal(logs.length, 2, "a different failure is logged once too");
	});

	it("a failed evidence capture aborts chat deletion and keeps the chat", async () => {
		const { svc } = countingService();
		const goal = createStudyGoalsStore(STUDY_GOALS_DIR).read().goals[0]!;
		const launched = svc.launch({ goalId: goal.id, skillId: goal.skills[1]!.id, type: "practice" }, at("2026-12-10", "09:30"), TZ);
		stores.chatStore.saveMessages(launched.chatId, solvedProblem("pd", at("2026-12-10", "09:35")));
		const evidenceFile = path.join(STUDY_GOALS_DIR, "evidence.json");
		const saved = fs.readFileSync(evidenceFile);
		fs.rmSync(evidenceFile);
		fs.mkdirSync(evidenceFile); // reads now fail with EISDIR
		try {
			const outcome = await deleteChatSession(launched.chatId, "preserve-graph");
			assert.equal(outcome.ok, false);
			assert.equal(!outcome.ok && outcome.code, "evidence_capture_failed");
			assert.equal(!outcome.ok && outcome.status, 500);
			assert.match(!outcome.ok ? outcome.error : "", /nothing was deleted/);
			assert.ok(stores.chatStore.getChat(launched.chatId), "the chat survives");
		} finally {
			fs.rmSync(evidenceFile, { recursive: true });
			fs.writeFileSync(evidenceFile, saved);
		}
		const retry = await deleteChatSession(launched.chatId, "preserve-graph");
		assert.equal(retry.ok, true);
		assert.ok(createStudyGoalsStore(STUDY_GOALS_DIR).readEvidence().some((e) => e.attemptId === `${launched.chatId}:pd`));
	});

	it("historical rows use the goal's time zone, not the server's", async () => {
		const bytes = new TextEncoder().encode("Japanese 101 notes for a Tokyo exchange term.");
		const p = proposer({ title: "JPN 101", date: null, format: { description: "", parts: [] }, skills: [{ key: "kanji", name: "Kanji", weight: 100, partLabels: [], evidence: [] }] });
		const svc = service(p.engine);
		const id = (await svc.importFiles([{ name: "jpn.md", bytes }])).sources[0]!.id;
		const { record } = await svc.propose([id]);
		const { goal } = svc.confirm({ proposalKey: record.key, title: "JPN 101", deadline: null, tz: "Asia/Tokyo", format: record.proposal.format, skills: record.proposal.skills });
		assert.equal(goal.tz, "Asia/Tokyo");
		const ts = Date.parse("2026-12-01T20:00:00Z"); // Tokyo 12-02 05:00; Denver 12-01 13:00
		const old = stores.chatStore.createChat("Old kanji practice", "practice");
		stores.chatStore.saveMessages(old.id, solvedProblem("k1", ts));
		const [row] = svc.mapHistorical(old.id, goal.id, "s1");
		assert.equal(row!.tz, "Asia/Tokyo");
		assert.equal(row!.localDate, logicalDate(ts + 2000, "Asia/Tokyo"));
		assert.equal(row!.localDate, "2026-12-02");
	});
});

describe("exam-ready Study Goals", () => {
	const testNow = () => serverNow({ NODE_ENV: "test", LH_NOW: "2026-12-10T16:00:00Z" });
	let goalId: string;
	let keyId: string;
	let pastId: string;
	let svc: ReturnType<typeof service>;

	it("warns on suspicious uploads and filters them before proposal and opening text", async () => {
		const material = Buffer.from("ACT course scope: Excel NPV, IRR, and PMT.");
		const sourceId = createHash("sha256").update(material).digest("hex");
		const proposal = actProposal(sourceId);
		const { engine } = proposer(proposal);
		svc = service(engine);
		const intake = await svc.importFiles([
			{ name: "ACT notes.md", bytes: material },
			{ name: "_answer-keys/final-solutions.md", bytes: Buffer.from("PRIVATE KEY EXCERPT") },
			{ name: "Past Exam.md", bytes: Buffer.from("EXCLUDED PAST EXAM") },
		], testNow());
		keyId = intake.sources[1]!.id;
		pastId = intake.sources[2]!.id;
		assert.ok(intake.sources.slice(1).every((source) => source.excluded));
		const { record } = await svc.propose([sourceId, keyId, pastId]);
		assert.deepEqual(record.sourceIds, [sourceId]);
		const { goal } = svc.confirm({ ...proposal, proposalKey: record.key, deadline: { date: "2026-12-14", tz: TZ } }, testNow());
		goalId = goal.id;
		// A legacy plan may cite sources that are excluded or key-named.
		createStudyGoalsStore(STUDY_GOALS_DIR).update((state) => {
			const saved = state.goals.find((row) => row.id === goalId)!;
			saved.skills[3]!.evidence.unshift({ sourceId: keyId, quote: "PRIVATE KEY EXCERPT" }, { sourceId: pastId, quote: "EXCLUDED PAST EXAM" });
		});
		const opening = svc.launch({ goalId, skillId: "s4" }, testNow(), TZ);
		assert.equal(opening.activity.type, "practice");
		assert.match(opening.openingText, /multiple-choice/);
		assert.match(opening.openingText, /including the relevant Excel functions/);
		assert.match(opening.openingText, /including Excel functions \(NPV, IRR, PMT\)/);
		assert.doesNotMatch(opening.openingText, /PRIVATE KEY|EXCLUDED PAST EXAM/);
		assert.match(svc.launch({ goalId, skillId: "s1" }, testNow(), TZ).openingText, /worked-problem exam format for Chapters 5 and 7/);
	});

	it("charges exactly once after a Practice answer and releases an abandoned block", () => {
		const now = testNow();
		const initial = svc.today(now, TZ).queue.usedMinutes;
		const block = svc.launch({ goalId, skillId: "s4" }, now, TZ);
		stores.chatStore.saveMessages(block.chatId, [native.newUserMessage(block.openingText)]);
		assert.equal(svc.today(now, TZ).queue.usedMinutes, initial);
		stores.chatStore.saveMessages(block.chatId, [native.newUserMessage(block.openingText), ...solvedProblem("budget", now).slice(0, 3)]);
		assert.equal(svc.today(now, TZ).queue.usedMinutes, initial + block.activity.minutes);
		assert.equal(svc.today(now, TZ).queue.usedMinutes, initial + block.activity.minutes);
		const abandoned = svc.launch({ goalId, skillId: "s1" }, now, TZ);
		assert.equal(svc.leaveChat(abandoned.chatId, false, now, TZ), null);
		assert.ok(stores.chatStore.getChat(abandoned.chatId));
		assert.equal(svc.studyChat(abandoned.chatId), false);
		assert.equal(svc.today(now, TZ).queue.usedMinutes, initial + block.activity.minutes);
	});

	it("freezes questions across restart, withholds the key, and grades only after complete submission", async () => {
		const multipleChoice = Array.from({ length: 25 }, (_, index) => ({
			skillId: "s4", question: `Excel question ${index + 1}?`, choices: ["A", "B", "C", "D"],
			correctChoice: 0, solution: "PRIVATE REHEARSAL KEY",
		}));
		const problems = Array.from({ length: 3 }, (_, index) => ({
			skillId: "s1", question: `Chapter 5 problem ${index + 1}?`, solution: "PRIVATE WORKED SOLUTION",
		}));
		const fake = createFauxCore({});
		fake.setResponses([
			() => fauxAssistantMessage([fauxToolCall("submit_rehearsal", { multipleChoice, problems })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("submit_worked_grades", { verdicts: [26, 27, 28].map((n) => ({ itemId: `q${n}`, correct: true })) })], { stopReason: "toolUse" }),
		]);
		const engine: PiEngine = { model: fake.getModel(), streamFn: fake.streamSimple };
		const rehearsal = await service(engine).startRehearsal(goalId, true);
		assert.equal(rehearsal.items.length, 28);
		assert.doesNotMatch(JSON.stringify(rehearsal), /PRIVATE|correctChoice|verdict|solution/);
		const stored = createStudyGoalsStore(STUDY_GOALS_DIR).readRehearsal(goalId);
		assert.ok(stored);
		assert.ok(!stored.sourceIds.includes(keyId) && !stored.sourceIds.includes(pastId));
		assert.equal(rehearsal.secondsLeft, 28 * 120, "two minutes a question");
		const resumed = await service(null).startRehearsal(goalId, false);
		assert.deepEqual(resumed.items, rehearsal.items);
		assert.ok(resumed.secondsLeft! <= rehearsal.secondsLeft!, "resuming does not restart the countdown");
		await assert.rejects(service(null).submitRehearsal(goalId, rehearsal.id, {}, testNow()), /Answer every question/);
		const evidenceBefore = createStudyGoalsStore(STUDY_GOALS_DIR).readEvidence();
		const answers = Object.fromEntries(rehearsal.items.map((item, index) => [item.id, item.kind === "problem" ? "my work" : index === 0 ? "1" : "0"]));
		const submitted = await service(engine).submitRehearsal(goalId, rehearsal.id, answers, testNow());
		assert.equal(submitted.result?.score, 0.97);
		assert.equal(submitted.result?.verdicts[0]?.correct, false);
		assert.equal(submitted.result?.verdicts[0]?.solution, "PRIVATE REHEARSAL KEY");
		assert.deepEqual(await service(null).submitRehearsal(goalId, rehearsal.id, {}, testNow()), submitted);
		assert.deepEqual(createStudyGoalsStore(STUDY_GOALS_DIR).readEvidence(), evidenceBefore);

		const again = createFauxCore({});
		again.setResponses([() => fauxAssistantMessage([fauxToolCall("submit_rehearsal", { multipleChoice, problems: [] })], { stopReason: "toolUse" })]);
		const second = await service({ model: again.getModel(), streamFn: again.streamSimple }).startRehearsal(goalId, false);
		const timeUp = await service(null).submitRehearsal(goalId, second.id, { q1: "0" }, serverNow() + 25 * 120_000);
		assert.equal(timeUp.result?.score, 0.04, "blanks count wrong once time is up");
	});
});

/**
 * Study Goals E2E fixes: source hashing (B1), intake dedupe (B2), weight
 * renormalising (B4), Canvas due-date zone conversion (B6), and the LH_NOW
 * test clock driving the later-day verify path.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-fixes-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService, StudyGoalsError } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { serverNow } = await import("../src/server/clock.ts");
const native = await import("../src/core/native-messages.ts");
const { dueAtInZone, renormalizeWeights, weightsTotal100, zonedEpoch } = await import("../src/core/study-goals/index.ts");
type LhMessage = import("../src/core/native-messages.ts").LhMessage;

const TZ = "America/Denver";
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const EMPTY = sha("");
const pdf = (body: string) => new TextEncoder().encode(`%PDF-1.7\n${body}`);

function service(dir: string, convertPdf?: (bytes: Uint8Array) => Promise<{ kind: "converted"; text: string }>) {
	return createStudyGoalsService({
		store: createStudyGoalsStore(dir),
		chats: { getChat: (id) => stores.chatStore.getChat(id), createChat: (t, k) => stores.chatStore.createChat(t, k), listChats: () => stores.chatStore.listChats(), stampSettings: () => {} },
		proposerEngine: async () => ({ refused: new StudyGoalsError("no model", 503) }),
		// Like a real converter: reads the buffer, then detaches it.
		convertPdf: convertPdf ?? (async (bytes) => {
			const text = new TextDecoder().decode(bytes);
			structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
			return { kind: "converted", text };
		}),
		resolveLearnerPath: (p) => {
			const abs = path.resolve(p);
			if (!abs.startsWith(ROOT)) throw new Error("Outside allowed folders");
			return abs;
		},
	});
}

describe("B1/B2: source hashing and dedupe", () => {
	it("two different PDFs get different ids and their own bytes and text", async () => {
		const dir = path.join(ROOT, "b1");
		const svc = service(dir);
		const a = pdf("syllabus text"), b = pdf("tables text");
		const expected = [sha(a), sha(b)];
		const bytes = [a.byteLength, b.byteLength];
		const out = await svc.importFiles([{ name: "a.pdf", bytes: a }, { name: "b.pdf", bytes: b }]);
		assert.deepEqual(out.sources.map((s) => s.id), expected);
		assert.notEqual(out.sources[0]!.id, EMPTY);
		assert.deepEqual(out.sources.map((s) => s.bytes), bytes);
		const store = createStudyGoalsStore(dir);
		assert.match(store.readSourceText(expected[0]!)!, /syllabus text/);
		assert.match(store.readSourceText(expected[1]!)!, /tables text/);
	});

	it("an identical file in one request is skipped and named; re-import keeps the first record and text", async () => {
		const svc = service(path.join(ROOT, "b2"));
		const bytes = new TextEncoder().encode("# Guide\nChapter 5");
		const out = await svc.importFiles([{ name: "guide.txt", bytes }, { name: "guide-copy.md", bytes: bytes.slice() }]);
		assert.equal(out.sources.length, 1);
		assert.deepEqual(out.duplicates, ["guide-copy.md"]);
		const again = await svc.importFiles([{ name: "other-name.txt", bytes: bytes.slice() }]);
		assert.equal(again.sources[0]!.name, "guide.txt");
		assert.deepEqual(again.duplicates, []);
	});

	it("re-keys a source stored under the empty-file hash when the record is read", () => {
		const dir = path.join(ROOT, "legacy");
		fs.mkdirSync(path.join(dir, "sources"), { recursive: true });
		fs.writeFileSync(path.join(dir, "sources", `${EMPTY}.md`), "old syllabus text");
		fs.writeFileSync(path.join(dir, "goals.json"), JSON.stringify({
			version: 1, settings: {}, activities: [], snoozes: [], historical: [],
			sources: [{ id: EMPTY, name: "Syllabus.pdf", kind: "pdf", bytes: 0, importedAt: "2026-12-08T00:00:00Z", textChars: 17 }],
			goals: [{ id: "g1", sourceIds: [EMPTY] }],
		}));
		const store = createStudyGoalsStore(dir);
		const record = store.read();
		const id = sha("old syllabus text");
		assert.equal(record.sources[0]!.id, id);
		assert.deepEqual(record.goals[0]!.sourceIds, [id]);
		assert.equal(store.readSourceText(id), "old syllabus text");
		store.update(() => {});
		assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "goals.json"), "utf-8")).sources[0].id, id, "persists on the next write");
	});
});

describe("B4: weights", () => {
	it("renormalises to exactly 100 and detects off-100 totals", () => {
		assert.equal(weightsTotal100([50, 50]), true);
		assert.equal(weightsTotal100([50, 44]), false);
		const out = renormalizeWeights([12.5, 12.5, 60, 9])!;
		assert.equal(Math.round(out.reduce((n, x) => n + x, 0) * 10) / 10, 100);
		assert.ok(out[2]! > out[0]!);
		assert.equal(Math.round(renormalizeWeights([1, 1, 1])!.reduce((n, x) => n + x, 0) * 10) / 10, 100);
		assert.equal(renormalizeWeights([0, 0]), null);
	});
});

describe("B6: Canvas due date zone", () => {
	it("converts the manifest offset to the goal zone", () => {
		assert.equal(dueAtInZone("2026-12-14T09:00:00-08:00", "America/Denver"), "2026-12-14 10:00");
		assert.equal(dueAtInZone("2026-12-14T17:00:00Z", "America/Denver"), "2026-12-14 10:00");
		assert.equal(dueAtInZone("2026-12-14T23:30:00-08:00", "Asia/Tokyo"), "2026-12-15 16:30");
		assert.equal(dueAtInZone("2026-12-14T09:00:00", "America/Denver"), null, "no offset: never guessed");
		assert.equal(dueAtInZone("2026-12-14T09:00:00-08:00", "Nope/Zone"), null);
	});

	it("the Canvas brief source states the due time in the learner's zone and keeps the manifest offset", async () => {
		const dir = path.join(ROOT, "exam");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "EXAM_BRIEF.md"), "Brief");
		fs.writeFileSync(path.join(dir, "exam-manifest.json"), JSON.stringify({
			schemaVersion: 1, course: { name: "Intermediate", courseCode: "ACT 301" },
			exam: { title: "Final", slug: "final", dueAt: "2026-12-14T09:00:00-08:00", pointsPossible: 100 }, files: [], pages: [],
		}));
		const svc = service(path.join(ROOT, "b6"));
		const out = await svc.importCanvas(dir, TZ);
		const text = createStudyGoalsStore(path.join(ROOT, "b6")).readSourceText(out.sources[0]!.id)!;
		assert.match(text, /Due \(Canvas\): 2026-12-14 10:00 America\/Denver \(manifest: 2026-12-14T09:00:00-08:00\)/);
	});
});

describe("LH_NOW test clock", () => {
	it("is honored only under NODE_ENV=test", () => {
		const t = zonedEpoch("2026-12-09", "10:00", TZ);
		assert.equal(serverNow({ NODE_ENV: "test", LH_NOW: String(t) }), t);
		assert.equal(serverNow({ NODE_ENV: "test", LH_NOW: "2026-12-09T17:00:00Z" }), t);
		assert.notEqual(serverNow({ NODE_ENV: "production", LH_NOW: String(t) }), t);
		assert.ok(Math.abs(serverNow({ NODE_ENV: "test", LH_NOW: "garbage" }) - Date.now()) < 5000);
	});

	it("same-day practice cannot verify; the same clean solve on a later LH_NOW day does", () => {
		const dir = path.join(ROOT, "clock");
		const svc = service(dir);
		const store = createStudyGoalsStore(dir);
		store.update((r) => {
			r.goals.push({
				id: "g", title: "Final", status: "active", deadline: { date: "2026-12-20", tz: TZ }, tz: TZ,
				format: { description: "", parts: [] }, skills: [{ id: "s1", name: "Ch 5", weight: 100, partLabels: [], evidence: [], order: 0 }],
				sourceIds: [], proposalKey: "pk", mockTarget: 0.8, createdAt: "x", confirmedAt: "x",
			});
		});
		const env = process.env.LH_NOW;
		const status = () => svc.today(serverNow(), TZ).progress[0]!.skills[0]!.status;
		try {
			process.env.LH_NOW = String(zonedEpoch("2026-12-08", "10:00", TZ));
			const day1 = svc.launch({ goalId: "g", skillId: "s1", type: "practice" }, serverNow(), TZ);
			const ts = serverNow();
			const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
			const asst = (content: unknown[], at: number) => ({ id: `a${at}`, role: "assistant", content, api: "faux", provider: "t", model: "t", usage, stopReason: "toolUse", timestamp: at }) as unknown as LhMessage;
			const ack = (id: string, name: string, at: number) => ({ id: `r${at}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], isError: false, timestamp: at }) as unknown as LhMessage;
			const solved = (id: string, at: number): LhMessage[] => [
				asst([{ type: "toolCall", id, name: native.PRACTICE_PROBLEM_TOOL, arguments: { statement: `Problem ${id}`, mode: "recall", modelSolution: "!" } }], at),
				ack(id, native.PRACTICE_PROBLEM_TOOL, at),
				{ ...native.newThinkingMessage(id, "answer"), timestamp: at + 1000 },
				asst([{ type: "toolCall", id: `c${id}`, name: native.PRACTICE_CONCLUDE_TOOL, arguments: { outcome: "solved", verdict: "ok", rung: null, missClass: null, retest: false } }], at + 2000),
				ack(`c${id}`, native.PRACTICE_CONCLUDE_TOOL, at + 2000),
			];
			stores.chatStore.saveMessages(day1.chatId, solved("p1", ts + 60_000));
			svc.reconcileChat(day1.chatId);
			assert.equal(status(), "learning", "a same-day clean solve does not verify");
			process.env.LH_NOW = String(zonedEpoch("2026-12-09", "10:00", TZ));
			const day2 = svc.launch({ goalId: "g", skillId: "s1", type: "practice" }, serverNow(), TZ);
			stores.chatStore.saveMessages(day2.chatId, solved("p2", serverNow() + 60_000));
			svc.reconcileChat(day2.chatId);
			assert.equal(status(), "verified");
		} finally {
			if (env === undefined) delete process.env.LH_NOW; else process.env.LH_NOW = env;
		}
	});
});

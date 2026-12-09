/**
 * Failures stay visible: a fault-injecting fake provider (hang, 429, 401,
 * malformed output, mid-stream drop) drives the proposer; learners get short
 * fixed messages with no provider detail. A failed evidence capture raises a
 * Today warning and is retried on the next read. Today reloads on focus and
 * after the 4 a.m. rollover. No real model calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createAssistantMessageEventStream, createFauxCore, fauxAssistantMessage, type AssistantMessage } from "@earendil-works/pi-ai";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-failures-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const {
	createStudyGoalsService, createEvidenceHooks, studyGoalsErrorResponse, StudyGoalsError, EVIDENCE_CAPTURE_WARNING,
} = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { classifyFailure, failureMessage, FAILURE_MESSAGES } = await import("../src/core/failure-messages.ts");
const { msUntilNextLogicalDay, watchTodayRefresh, zonedEpoch, logicalDate } = await import("../src/core/study-goals/index.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");
type PiEngine = import("../src/agent/models.ts").PiEngine;
type StudyGoalsStore = import("../src/store/study-goals.ts").StudyGoalsStore;

const TZ = "America/Denver";
const DETAIL = "https://api.example.test/v1/messages req_01SECRET sk-secret-123";
const SECRETS = ["example.test", "req_01SECRET", "sk-secret-123"];

// ── the fault-injecting fake provider ──
type Fault = "hang" | "429" | "401" | "malformed-json" | "mid-stream-drop";
const model = createFauxCore({}).getModel();
function faultyEngine(fault: Fault): PiEngine {
	const streamFn = ((_model: unknown, _context: unknown, options?: { signal?: AbortSignal }) => {
		const stream = createAssistantMessageEventStream();
		const fail = (errorMessage: string) => stream.end(fauxAssistantMessage("", { stopReason: "error", errorMessage }) as AssistantMessage);
		switch (fault) {
			case "hang":
				options?.signal?.addEventListener("abort", () => stream.end(fauxAssistantMessage("", { stopReason: "aborted" }) as AssistantMessage), { once: true });
				break;
			case "429": fail(`429 Too Many Requests: rate limit exceeded. ${DETAIL}`); break;
			case "401": fail(`401 invalid x-api-key. ${DETAIL}`); break;
			case "malformed-json": stream.end(fauxAssistantMessage('{"title": "Final", "skills": [', { stopReason: "stop" }) as AssistantMessage); break;
			case "mid-stream-drop":
				stream.push({ type: "start", partial: fauxAssistantMessage("", { stopReason: "stop" }) as AssistantMessage });
				fail(`terminated: other side closed. ${DETAIL}`);
				break;
		}
		return stream;
	}) as unknown as PiEngine["streamFn"];
	return { model, streamFn };
}

function service(engine: PiEngine, extra: { store?: StudyGoalsStore; proposerTimeoutMs?: number; takeNotices?: () => string[] } = {}) {
	return createStudyGoalsService({
		store: extra.store ?? createStudyGoalsStore(STUDY_GOALS_DIR),
		chats: {
			getChat: (id) => stores.chatStore.getChat(id),
			createChat: (title, kind) => stores.chatStore.createChat(title, kind),
			listChats: () => stores.chatStore.listChats(),
			stampSettings: () => {},
		},
		proposerEngine: async () => engine,
		convertPdf: async () => ({ kind: "converted", text: "" }),
		resolveLearnerPath: (p) => p,
		...(extra.proposerTimeoutMs ? { proposerTimeoutMs: extra.proposerTimeoutMs } : {}),
		...(extra.takeNotices ? { takeNotices: extra.takeNotices } : {}),
	});
}

async function proposeWith(fault: Fault, timeoutMs = 5000) {
	const svc = service(faultyEngine(fault), { proposerTimeoutMs: timeoutMs });
	const bytes = new TextEncoder().encode(`Final exam notes for ${fault}. 100 points.`);
	const id = (await svc.importFiles([{ name: `${fault}.md`, bytes }])).sources[0]!.id;
	const started = Date.now();
	try {
		await svc.propose([id]);
	} catch (err) {
		return { err, ms: Date.now() - started };
	}
	assert.fail("the proposer should have failed");
}
const noDetail = (text: string) => { for (const secret of SECRETS) assert.ok(!text.includes(secret), `leaked ${secret}: ${text}`); };

describe("failure classification", () => {
	it("maps timeouts, rate limits, network drops and rejected keys; leaves the rest alone", () => {
		assert.equal(classifyFailure(new Error("Request timed out")), "timeout");
		assert.equal(classifyFailure(Object.assign(new Error("x"), { name: "TimeoutError" })), "timeout");
		assert.equal(classifyFailure(new Error("429 Too Many Requests")), "rate-limit");
		assert.equal(classifyFailure({ status: 429 }), "rate-limit");
		assert.equal(classifyFailure(new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) })), "network");
		assert.equal(classifyFailure(new Error("terminated")), "network");
		assert.equal(classifyFailure(new Error("401 invalid x-api-key")), "auth");
		assert.equal(classifyFailure(new Error("The proposer finished without submitting a proposal.")), null);
		assert.equal(failureMessage(new Error("boom")), null);
		assert.equal(failureMessage("rate limit hit"), FAILURE_MESSAGES["rate-limit"]);
	});
	it("a 403 is a refusal with its own message, a 401 stays a rejected key", () => {
		assert.equal(classifyFailure({ status: 403 }), "forbidden");
		assert.equal(classifyFailure(new Error("403 Forbidden")), "forbidden");
		assert.equal(failureMessage({ status: 403 }), "The provider refused the request. Check your key and its permissions in Settings.");
		assert.equal(classifyFailure({ status: 401 }), "auth");
		assert.equal(failureMessage(new Error("401 invalid x-api-key")), FAILURE_MESSAGES.auth);
	});
	it("a local save failure is never a timeout, even when its text says timed out", () => {
		const saveMessage = "Couldn't save your work. Try again.";
		assert.equal(FAILURE_MESSAGES.save, saveMessage);
		assert.equal(failureMessage(Object.assign(new Error("write failed"), { code: "ENOSPC" })), saveMessage);
		assert.equal(failureMessage(Object.assign(new Error("EACCES: permission denied, open '/data/chats/c.json'"), { code: "EACCES" })), saveMessage);
		assert.equal(failureMessage(new Error("Could not save the session: timed out waiting for the file lock")), saveMessage);
		assert.equal(failureMessage(Object.assign(new Error("write timed out"), { code: "EBUSY" })), saveMessage);
		assert.equal(failureMessage(new Error("Request timed out")), FAILURE_MESSAGES.timeout, "a provider timeout is still a timeout");
	});
});

describe("the proposer under provider faults", () => {
	it("a hung provider is aborted at the timeout and reported as a timeout", async () => {
		const { err, ms } = await proposeWith("hang", 60);
		assert.ok(err instanceof StudyGoalsError);
		assert.equal(err.message, FAILURE_MESSAGES.timeout);
		assert.equal(err.status, 504);
		assert.ok(ms < 3000, `aborted promptly (${ms} ms)`);
	});
	it("the production deadline is 60 seconds", async () => {
		const { PROPOSER_TIMEOUT_MS } = await import("../src/server/study-goals.ts");
		assert.equal(PROPOSER_TIMEOUT_MS, 60_000);
	});
	it("a 429 becomes the rate-limit message without provider detail", async () => {
		const { err } = await proposeWith("429");
		assert.ok(err instanceof StudyGoalsError);
		assert.equal(err.message, FAILURE_MESSAGES["rate-limit"]);
		assert.equal(err.status, 429);
		noDetail(err.message);
	});
	it("a rejected key becomes the auth message", async () => {
		const { err } = await proposeWith("401");
		assert.ok(err instanceof StudyGoalsError);
		assert.equal(err.message, FAILURE_MESSAGES.auth);
		noDetail(err.message);
	});
	it("a mid-stream drop becomes the network message", async () => {
		const { err } = await proposeWith("mid-stream-drop");
		assert.ok(err instanceof StudyGoalsError);
		assert.equal(err.message, FAILURE_MESSAGES.network);
		noDetail(err.message);
	});
	it("malformed JSON never submits a proposal and shows no provider detail", async () => {
		const { err } = await proposeWith("malformed-json");
		assert.ok(err instanceof Error);
		assert.equal(err.message, "The proposer finished without submitting a proposal.");
		noDetail(err.message);
	});
	it("the HTTP error response carries the short message and status", async () => {
		const res = studyGoalsErrorResponse(new Error(`429 rate limit ${DETAIL}`));
		assert.equal(res.status, 429);
		const body = await res.json() as { error: string };
		assert.equal(body.error, FAILURE_MESSAGES["rate-limit"]);
		noDetail(JSON.stringify(body));
	});
});

describe("evidence capture failures", () => {
	it("a failed capture raises a Today warning and the next read retries it", () => {
		const real = createStudyGoalsStore(STUDY_GOALS_DIR);
		let failing = false;
		const store: StudyGoalsStore = { ...real, appendEvidence: (rows) => { if (failing) throw new Error("disk full"); return real.appendEvidence(rows); } };
		const svc = service(faultyEngine("429"), { store });
		real.update((r) => {
			r.goals.push({
				id: "gw", title: "Final", status: "active", deadline: { date: "2026-12-30", tz: TZ }, tz: TZ,
				format: { description: "", parts: [] }, skills: [{ id: "s1", name: "Ch 5", weight: 100, partLabels: [], evidence: [], order: 0 }],
				sourceIds: [], proposalKey: "pk-w", mockTarget: 0.8, createdAt: "x", confirmedAt: "x",
			});
		});
		const launched = svc.launch({ goalId: "gw", skillId: "s1", type: "practice" }, Date.now(), TZ);
		const logged: unknown[][] = [];
		const hooks = createEvidenceHooks(() => svc, (...args) => logged.push(args));

		failing = true;
		hooks.afterSettle(launched.chatId);
		assert.equal(logged.length, 1, "the failure is logged once");
		assert.deepEqual(svc.today(Date.now(), TZ).warnings, [EVIDENCE_CAPTURE_WARNING], "still failing on read: warning stays, read does not throw");

		failing = false;
		const view = svc.today(Date.now(), TZ);
		assert.deepEqual(view.warnings, [], "the next read retried and cleared it");
	});

	it("a finished-late delete notice and a capture warning show together on one Today read", () => {
		const real = createStudyGoalsStore(STUDY_GOALS_DIR);
		let failing = true;
		const store: StudyGoalsStore = { ...real, appendEvidence: (rows) => { if (failing) throw new Error("disk full"); return real.appendEvidence(rows); } };
		let queued = ['Finished deleting "Practice: Ch 5", a delete that was interrupted.'];
		const svc = service(faultyEngine("429"), { store, takeNotices: () => queued.splice(0) });
		const launched = svc.launch({ goalId: "gw", skillId: "s1", type: "practice" }, Date.now(), TZ);
		svc.noteCaptureFailure(launched.chatId);
		const both = svc.today(Date.now(), TZ);
		assert.deepEqual(both.notices, ['Finished deleting "Practice: Ch 5", a delete that was interrupted.']);
		assert.deepEqual(both.warnings, [EVIDENCE_CAPTURE_WARNING]);
		failing = false;
		queued = [];
		const later = svc.today(Date.now(), TZ);
		assert.deepEqual(later.notices, []);
		assert.deepEqual(later.warnings, []);
	});
});

describe("Today refresh", () => {
	it("counts down to the next 4 a.m. in the learner's zone, across a DST change", () => {
		const evening = zonedEpoch("2026-12-08", "22:00", TZ);
		assert.equal(msUntilNextLogicalDay(evening, TZ), 6 * 3_600_000);
		const lateNight = zonedEpoch("2026-12-09", "02:00", TZ);
		assert.equal(msUntilNextLogicalDay(lateNight, TZ), 2 * 3_600_000);
		const beforeSpring = zonedEpoch("2027-03-13", "22:00", TZ); // spring forward overnight: 5 real hours to 04:00
		assert.equal(msUntilNextLogicalDay(beforeSpring, TZ), 5 * 3_600_000);
	});

	function harness(startMs: number) {
		let clock = startMs;
		const listeners = new Map<string, () => void>();
		const target = {
			addEventListener: (type: string, fn: () => void) => { listeners.set(type, fn); },
			removeEventListener: (type: string) => { listeners.delete(type); },
		};
		const visibility = { ...target, visibilityState: "visible" };
		const timers: { fn: () => void; ms: number; live: boolean }[] = [];
		let refreshes = 0;
		const stop = watchTodayRefresh({
			refresh: () => { refreshes++; }, tz: TZ, now: () => clock,
			focusTarget: target, visibilityTarget: visibility,
			setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
			clearTimer: (h) => { (h as { live: boolean }).live = false; },
		});
		return { listeners, timers, visibility, stop, setClock: (v: number) => { clock = v; }, refreshes: () => refreshes };
	}

	it("refreshes on window focus and when the page becomes visible, not while hidden", () => {
		const h = harness(zonedEpoch("2026-12-08", "10:00", TZ));
		h.listeners.get("focus")!();
		assert.equal(h.refreshes(), 1);
		h.visibility.visibilityState = "hidden";
		h.listeners.get("visibilitychange")!();
		assert.equal(h.refreshes(), 1);
		h.visibility.visibilityState = "visible";
		h.listeners.get("visibilitychange")!();
		assert.equal(h.refreshes(), 2);
		h.stop();
		assert.equal(h.listeners.size, 0);
	});

	it("refreshes once after the 4 a.m. rollover and keeps watching", () => {
		const start = zonedEpoch("2026-12-08", "23:00", TZ);
		const h = harness(start);
		const first = h.timers[0]!;
		assert.equal(first.ms, 5 * 3_600_000, "armed for 04:00");
		h.setClock(zonedEpoch("2026-12-09", "04:00", TZ));
		assert.equal(logicalDate(zonedEpoch("2026-12-09", "04:00", TZ), TZ), "2026-12-09");
		first.fn();
		assert.equal(h.refreshes(), 1);
		assert.equal(h.timers.length, 2, "re-armed for the next day");
		h.stop();
		assert.equal(h.timers[1]!.live, false, "disposing cancels the timer");
	});

	it("a timer that fires before the day changed does not refresh", () => {
		const h = harness(zonedEpoch("2026-12-08", "23:00", TZ));
		h.timers[0]!.fn();
		assert.equal(h.refreshes(), 0);
		assert.equal(h.timers.length, 2);
	});
});

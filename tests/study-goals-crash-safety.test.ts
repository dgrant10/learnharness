/**
 * Crash safety over an isolated data profile: a launch that dies after the
 * chat was created adopts that chat (no second chat), and a chat delete that
 * dies mid-way is finished by the next start from its journal.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-crash-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsService } = await import("../src/server/study-goals.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { deleteChatSession, recoverPendingChatDeletions } = await import("../src/server/chats.ts");
const { pendingDeleteJournal, takeRecoveryNotices } = await import("../src/store/delete-journal.ts");
const { STUDY_GOALS_DIR, PATHS } = await import("../config.ts");

const TZ = "America/Denver";
const nothing = async () => ({ refused: new Error("no model") as never });

function service(overrides: { createChat?: (title: string, kind?: "practice") => { id: string; title: string }; takeNotices?: () => string[] } = {}) {
	return createStudyGoalsService({
		store: createStudyGoalsStore(STUDY_GOALS_DIR),
		chats: {
			getChat: (id) => stores.chatStore.getChat(id),
			createChat: overrides.createChat ?? ((title, kind) => stores.chatStore.createChat(title, kind)),
			listChats: () => stores.chatStore.listChats(),
			stampSettings: () => {},
		},
		proposerEngine: nothing,
		...(overrides.takeNotices ? { takeNotices: overrides.takeNotices } : {}),
		convertPdf: async () => ({ kind: "converted", text: "" }),
		resolveLearnerPath: (p) => p,
	});
}

function seedGoal(id: string) {
	createStudyGoalsStore(STUDY_GOALS_DIR).update((r) => {
		r.goals.push({
			id, title: "Final", status: "active", deadline: { date: "2026-12-30", tz: TZ }, tz: TZ,
			format: { description: "", parts: [] }, skills: [{ id: "s1", name: "Ch 5", weight: 100, partLabels: [], evidence: [], order: 0 }],
			sourceIds: [], proposalKey: `pk-${id}`, mockTarget: 0.8, createdAt: "x", confirmedAt: "x",
		});
	});
}
const chatFiles = () => fs.readdirSync(PATHS.chats).filter((f) => f.endsWith(".json"));

describe("launch adopts the chat a crash left behind", () => {
	it("throw after createChat, then a new service returns the same chat id and chats/ has one file", () => {
		seedGoal("g1");
		const crashing = service({
			createChat: (title, kind) => {
				stores.chatStore.createChat(title, kind);
				throw new Error("simulated crash after createChat");
			},
		});
		const now = Date.now();
		assert.throws(() => crashing.launch({ goalId: "g1", skillId: "s1", type: "practice" }, now, TZ), /simulated crash/);
		const before = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities[0]!;
		assert.equal(before.status, "launching");
		assert.equal(before.chatId, undefined);
		assert.equal(chatFiles().length, 1);
		const orphan = stores.chatStore.listChats()[0]!.id;

		const restarted = service(); // startup adopts
		const adopted = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities[0]!;
		assert.equal(adopted.chatId, orphan);
		assert.equal(adopted.status, "open");
		const launched = restarted.launch({ goalId: "g1", skillId: "s1", type: "practice" }, now, TZ);
		assert.equal(launched.chatId, orphan);
		assert.equal(launched.created, false);
		assert.equal(launched.needsOpening, true);
		assert.equal(chatFiles().length, 1, "no second chat");
	});

	it("adopts on read (Today) and on launch when the service was already running", () => {
		seedGoal("g2");
		const live = service();
		const failing = service({
			createChat: (title, kind) => {
				stores.chatStore.createChat(title, kind);
				throw new Error("simulated crash after createChat");
			},
		});
		const now = Date.now();
		assert.throws(() => failing.launch({ goalId: "g2", skillId: "s1", type: "practice" }, now, TZ), /simulated crash/);
		assert.equal(createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.filter((a) => a.goalId === "g2")[0]!.chatId, undefined);
		live.today(now, TZ);
		const row = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.filter((a) => a.goalId === "g2")[0]!;
		assert.equal(row.status, "open");
		assert.ok(row.chatId);
	});

	it("does not adopt a chat that already has messages or a different title", () => {
		seedGoal("g3");
		const failing = service({
			createChat: (_title, kind) => {
				stores.chatStore.createChat("Something else", kind);
				throw new Error("simulated crash");
			},
		});
		assert.throws(() => failing.launch({ goalId: "g3", skillId: "s1", type: "practice" }, Date.now(), TZ), /simulated/);
		service();
		assert.equal(createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.find((a) => a.goalId === "g3")!.chatId, undefined);
	});
});

describe("chat delete journal", () => {
	it("a crash mid-delete leaves the journal, and the next start completes the delete", async () => {
		seedGoal("g4");
		const svc = service();
		const launched = svc.launch({ goalId: "g4", skillId: "s1", type: "practice" }, Date.now(), TZ);
		const realDelete = stores.chatStore.deleteChat;
		stores.chatStore.deleteChat = () => { throw new Error("simulated kill before the chat file is removed"); };
		try {
			await assert.rejects(() => deleteChatSession(launched.chatId, "preserve-graph"), /simulated kill/);
		} finally {
			stores.chatStore.deleteChat = realDelete;
		}
		assert.ok(stores.chatStore.getChat(launched.chatId), "the chat survived the crash");
		const title = stores.chatStore.getChat(launched.chatId)!.title;
		assert.deepEqual(pendingDeleteJournal().map((e) => e.chatId), [launched.chatId]);

		assert.equal(recoverPendingChatDeletions(), 1); // the next start
		assert.equal(stores.chatStore.getChat(launched.chatId), null);
		assert.deepEqual(pendingDeleteJournal(), []);
		assert.equal(recoverPendingChatDeletions(), 0, "idempotent");

		// Not silent: Today shows one notice naming what was deleted, once.
		const seen = service({ takeNotices: takeRecoveryNotices });
		const first = seen.today(Date.now(), TZ).notices;
		assert.deepEqual(first, [`Finished deleting "${title}", a delete that was interrupted.`]);
		assert.deepEqual(seen.today(Date.now(), TZ).notices, [], "shown once");
	});

	it("a clean delete of a linked chat leaves no journal entry; unlinked chats never journal", async () => {
		seedGoal("g5");
		const launched = service().launch({ goalId: "g5", skillId: "s1", type: "practice" }, Date.now(), TZ);
		assert.equal((await deleteChatSession(launched.chatId, "preserve-graph")).ok, true);
		assert.deepEqual(pendingDeleteJournal(), []);
		const plain = stores.chatStore.createChat("Plain");
		assert.equal((await deleteChatSession(plain.id, "preserve-graph")).ok, true);
		assert.deepEqual(pendingDeleteJournal(), []);
	});
});

describe("relaunch after a failed launch", () => {
	it("gets a fresh launchedAt, so the adoption window does not widen back", () => {
		seedGoal("g6");
		const noChat = service({ createChat: () => { throw new Error("simulated crash before any chat exists"); } });
		const first = Date.now() - 60_000;
		assert.throws(() => noChat.launch({ goalId: "g6", skillId: "s1", type: "practice" }, first, TZ), /simulated crash/);
		const firstStamp = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.find((a) => a.goalId === "g6")!.launchedAt;
		assert.equal(firstStamp, new Date(first).toISOString());

		const second = Date.now() + 60_000; // later than any chat created in this test
		assert.throws(() => noChat.launch({ goalId: "g6", skillId: "s1", type: "practice" }, second, TZ), /simulated crash/);
		const activity = createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.find((a) => a.goalId === "g6")!;
		assert.equal(activity.launchedAt, new Date(second).toISOString(), "the relaunch stamped a new launchedAt");

		// An empty chat with the same title made now predates the relaunch: it must not be adopted.
		const title = createStudyGoalsStore(STUDY_GOALS_DIR).read().goals.find((g) => g.id === "g6")!;
		const lookalike = stores.chatStore.createChat(`Practice: ${title.skills[0]!.name} (${title.title})`, "practice");
		service();
		assert.equal(createStudyGoalsStore(STUDY_GOALS_DIR).read().activities.find((a) => a.goalId === "g6")!.chatId, undefined);
		assert.ok(stores.chatStore.getChat(lookalike.id));
	});
});

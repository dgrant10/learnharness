/** Remote chat routes serve only chats launched by a study block. Isolated
 *  data profile; refused requests and idle reads make no model calls. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { StudyActivity } from "../src/core/study-goals/contracts.ts";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ios-scope-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
process.env.LH_AUTH_FILE = path.join(ROOT, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
process.env.LH_TAILSCALE_ACCESS = "1";
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { GET } = await import("../app/api/chats/[id]/route.ts");
const stream = await import("../app/api/chats/[id]/stream/route.ts");
const { POST } = await import("../app/api/chat/route.ts");
const navigate = await import("../app/api/study-goals/navigate/route.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { stores } = await import("../src/server/stores.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { STUDY_GOALS_DIR } = await import("../config.ts");

const remote = { "x-forwarded-for": "100.100.0.7", "x-forwarded-proto": "https", "tailscale-user-login": "learner@example.com" };
const local = { "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "http", host: "127.0.0.1" };
const read = (id: string, headers: Record<string, string>) =>
	GET(new Request(`http://127.0.0.1/api/chats/${id}`, { headers }), { params: Promise.resolve({ id }) });
const attach = (id: string) =>
	stream.GET(new Request(`http://127.0.0.1/api/chats/${id}/stream`, { headers: remote }), { params: Promise.resolve({ id }) });
const send = (chatId: string) => POST(new Request("http://127.0.0.1/api/chat", {
	method: "POST", headers: remote, body: JSON.stringify({ chatId, input: { type: "text", text: "Hello" } }),
}));

const leave = (chatId: string, headers: Record<string, string>) => navigate.POST(new Request("http://127.0.0.1/api/study-goals/navigate", {
	method: "POST", headers, body: JSON.stringify({ chatId, tz: "America/Denver", next: false }),
}));

test("remote chat read, stream, send and navigation refuse every chat that no study block launched", async () => {
	const block = stores.chatStore.createChat("Block chat");
	const mapped = stores.chatStore.createChat("Mapped chat");
	const ordinary = stores.chatStore.createChat("private ordinary chat");
	createStudyGoalsStore(STUDY_GOALS_DIR).update((record) => {
		record.activities.push({
			id: "a", goalId: "g", skillId: "s", type: "teach", chatId: block.id, status: "open",
			minutes: 15, localDate: "2026-12-09", tz: "America/Denver", launchedAt: "2026-12-09T00:00:00Z",
		} as StudyActivity);
		record.historical.push({ chatId: mapped.id, goalId: "g", skillId: "s", mappedAt: "2026-12-09T00:00:00Z" });
	});

	assert.equal((await read(block.id, remote)).status, 200);
	assert.equal((await attach(block.id)).status, 200);
	for (const id of [ordinary.id, mapped.id, "missing"]) {
		for (const response of [await read(id, remote), await attach(id), await send(id), await leave(id, remote)]) {
			assert.equal(response.status, 404, id);
			assert.deepEqual(await response.json(), { error: "The requested study item was not found." });
		}
	}
	// A running turn outside the scope is not disclosed, and its history is not reconciled.
	const goalsFile = path.join(STUDY_GOALS_DIR, "evidence.json");
	assert.ok(beginTurn(ordinary.id));
	try {
		assert.equal((await leave(ordinary.id, remote)).status, 404);
		assert.equal((await leave(ordinary.id, local)).status, 409);
	} finally { endTurn(ordinary.id); }
	assert.equal(fs.existsSync(goalsFile), false);
	assert.equal((await leave(block.id, remote)).status, 200);
	assert.equal((await read(ordinary.id, local)).status, 200);
	assert.equal(stores.chatStore.getChat(ordinary.id)!.messages.length, 0);
});

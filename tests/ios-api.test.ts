import assert from "node:assert/strict";
import { test } from "node:test";
import { logProviderError } from "../src/agent/provider-error-log.ts";
import type { ChatRecord } from "../src/core/contracts.ts";
import { IOS_TURN_ERROR, iosChat, iosChatSubmission, iosLaunch, iosRehearsal, iosScopedResponse, iosToday, iosTurnProjector } from "../src/server/ios-api.ts";
import type { TurnWireEvent } from "../src/server/pi/ui-stream.ts";
import { StudyGoalsError, studyGoalsErrorResponse, type TodayView } from "../src/server/study-goals.ts";
import { clearTurnFailure, rememberTurnFailure, settledTurnResponse } from "../src/server/turn-runs.ts";

const sensitive = "upstream key fixture-private-detail";

test("Today, launch and rehearsal project only the iOS fields", () => {
	const block = { id: "b", goalId: "g", skillId: "s", type: "teach", minutes: 15, deadlineAt: null, private: sensitive };
	const view = {
		queue: { localDate: "2026-12-09", upcoming: [block], done: [], budgetMinutes: 60 },
		goals: [{
			id: "g", title: "Goal", course: "ACT 301", sourceIds: [sensitive],
			skills: [{ id: "s", name: "Skill", order: 0, partLabels: ["Part I"], evidence: [{ locator: sensitive }] }],
			format: { parts: [{ itemType: "multiple-choice", itemCount: 30, evidence: [sensitive] }] },
		}],
		progress: [{ goalId: "g", skills: [{ skillId: "s", status: "gap", private: sensitive }] }],
		sources: [{ filePath: sensitive }], settings: { private: sensitive },
	} as unknown as TodayView;
	assert.deepEqual(JSON.parse(JSON.stringify(iosToday(view))), {
		queue: { localDate: "2026-12-09", upcoming: [{ id: "b", goalId: "g", skillId: "s", type: "teach", minutes: 15, deadlineAt: null }], done: [] },
		goals: [{ id: "g", title: "Goal", course: "ACT 301", skills: [{ id: "s", name: "Skill", partLabels: ["Part I"], order: 0 }],
			format: { parts: [{ itemType: "multiple-choice", itemCount: 30 }] } }],
		progress: [{ goalId: "g", skills: [{ skillId: "s", status: "gap" }] }],
	});
	assert.deepEqual(iosLaunch({
		chatId: "c", title: "Skill", openingText: "Study", needsOpening: true, created: true, activity: {} as never,
	}), { chatId: "c", title: "Skill", openingText: "Study", needsOpening: true });
	const item = { id: "q", skillId: sensitive, kind: "multiple-choice" as const, question: "Which?", choices: ["A"] };
	assert.deepEqual(iosRehearsal({ id: "r", items: [item] }).items, [{ id: "q", kind: "multiple-choice", question: "Which?", choices: ["A"] }]);
});

test("chat omits native history and only accepts text submission", () => {
	const chat = {
		id: "c", title: "Skill", settings: { private: sensitive },
		messages: [
			{ role: "user", content: [{ type: "text", text: "Question" }, { type: "image", data: sensitive }] },
			{ role: "assistant", content: [{ type: "thinking", thinking: sensitive }, { type: "text", text: "Reply" }] },
			{ role: "assistant", stopReason: "error", errorMessage: sensitive, content: [{ type: "text", text: sensitive }] },
			{ role: "toolResult", content: [{ type: "text", text: sensitive }] },
			{ role: "custom", content: sensitive },
		],
	} as unknown as ChatRecord;
	assert.deepEqual(iosChat(chat, false, true), {
		id: "c", title: "Skill", turnInFlight: false, hasMessages: true, turnError: IOS_TURN_ERROR,
		messages: [{ role: "user", text: "Question" }, { role: "assistant", text: "Reply" }],
	});
	const input = { type: "text", text: "Question" };
	assert.deepEqual(iosChatSubmission({ chatId: "c", input }), { chatId: "c", input });
	assert.equal(iosChatSubmission({ chatId: "c", input: { ...input, images: [] } }), undefined);
	assert.equal(iosChatSubmission({ chatId: "c", input: { type: "plugin-question-answer" } }), undefined);
	assert.equal(iosChatSubmission(null), undefined);
});

test("SSE emits only text deltas and a fixed error for live or settled failures", async (t) => {
	const project = iosTurnProjector();
	const event = (type: string, text: string, stopReason = "stop") => ({
		type, message: { role: "assistant", content: [{ type: "thinking", thinking: sensitive }, { type: "text", text }], stopReason, errorMessage: sensitive },
	}) as TurnWireEvent;
	assert.equal(project({ type: "tool_execution_end", result: sensitive } as TurnWireEvent), undefined);
	assert.deepEqual(project(event("message_update", "First")), { type: "text_delta", text: "First" });
	assert.deepEqual(project(event("message_end", "First reply.")), { type: "text_delta", text: " reply." });
	assert.deepEqual(project(event("message_end", "Second reply.")), { type: "text_delta", text: "\n\nSecond reply." });
	assert.deepEqual(project(event("message_end", sensitive, "error")), { type: "error", errorText: IOS_TURN_ERROR });
	assert.equal(project({ type: "error", errorText: sensitive }), undefined);
	const chatId = "ios-failed-turn";
	rememberTurnFailure(chatId, sensitive);
	t.after(() => clearTurnFailure(chatId));
	const response = await settledTurnResponse(chatId, iosTurnProjector()).text();
	assert.equal(response, `data: ${JSON.stringify({ type: "error", errorText: IOS_TURN_ERROR })}\n\ndata: [DONE]\n\n`);
	assert.match(await settledTurnResponse(chatId).text(), /fixture-private-detail/);
});

test("SSE streams send_to_user prose as text and no other tool input", () => {
	const project = iosTurnProjector();
	const update = (type: string, message: string) => ({
		type, message: { role: "assistant", stopReason: "toolUse", content: [
			{ type: "toolCall", id: "a", name: "send_to_user", arguments: { message } },
			{ type: "toolCall", id: "b", name: "read", arguments: { path: sensitive, message: sensitive } },
		] },
	}) as unknown as TurnWireEvent;
	assert.deepEqual(project(update("message_update", "Compare")), { type: "text_delta", text: "Compare" });
	assert.deepEqual(project(update("message_end", "Compare FIFO.")), { type: "text_delta", text: " FIFO." });
});

test("HTTP errors and provider logs mask details for remote requests and preserve local detail", async (t) => {
	const previous = process.env.LH_TAILSCALE_ACCESS;
	process.env.LH_TAILSCALE_ACCESS = "1";
	t.after(() => {
		if (previous === undefined) delete process.env.LH_TAILSCALE_ACCESS;
		else process.env.LH_TAILSCALE_ACCESS = previous;
	});
	const log = t.mock.method(console, "error", () => {});
	const remote = new Request("https://mac.example.ts.net/api/study-goals", {
		headers: { "x-forwarded-proto": "https", "x-forwarded-for": "100.64.0.8", "tailscale-user-login": "owner@example.test" },
	});
	const local = new Request("http://127.0.0.1/api/study-goals", {
		headers: { "x-forwarded-proto": "http", "x-forwarded-for": "127.0.0.1" },
	});
	const handle = async (remote: boolean) => {
		await Promise.resolve();
		logProviderError("[test] Model failed.", sensitive);
		return studyGoalsErrorResponse(new StudyGoalsError(sensitive, 503), remote);
	};
	const external = await iosScopedResponse(remote, handle);
	assert.equal(external.status, 503);
	assert.equal(external.headers.get("Cache-Control"), "no-store");
	assert.doesNotMatch(await external.text(), /fixture-private-detail/);
	assert.deepEqual(log.mock.calls[0]?.arguments, ["[test] Model failed."]);
	const direct = await iosScopedResponse(local, handle);
	assert.match(await direct.text(), /fixture-private-detail/);
	assert.deepEqual(log.mock.calls[1]?.arguments, ["[test] Model failed.", sensitive]);

	const thrown = await iosScopedResponse(remote, () => { throw new Error(sensitive); });
	assert.equal(thrown.status, 500);
	assert.doesNotMatch(await thrown.text(), /fixture-private-detail/);
	assert.deepEqual(log.mock.calls[2]?.arguments, ["[tailscale] iOS API request failed."]);
});

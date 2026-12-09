import type { ChatRecord } from "../core/contracts.ts";
import { withRestrictedProviderLogs } from "../agent/provider-error-log.ts";
import { failedOutputCallIds, userFacingTextOf } from "../core/native-messages.ts";
import type { RehearsalView, TodayBlock } from "../core/study-goals/contracts.ts";
import type { LaunchResult, TodayView } from "./study-goals.ts";
import type { TurnWireEvent } from "./pi/ui-stream.ts";
import { isTailscaleRequest } from "./tailscale-access.ts";

export const IOS_TURN_ERROR = "The study reply failed. Try again from your Mac or iPhone.";

export function iosChatSubmission(body: { chatId?: unknown; input?: unknown } | null) {
	const input = body?.input;
	if (!body || typeof body.chatId !== "string" || !body.chatId ||
		!input || typeof input !== "object" || !("type" in input) || input.type !== "text" ||
		!("text" in input) || typeof input.text !== "string" || !input.text.trim() ||
		Object.keys(body).some((key) => key !== "chatId" && key !== "input") ||
		Object.keys(input).some((key) => key !== "type" && key !== "text")) return;
	return { chatId: body.chatId, input: { type: "text" as const, text: input.text } };
}

export function iosErrorResponse(status: number): Response {
	const messages: Record<number, string> = {
		400: "The request is invalid.",
		403: "This action is not available over Tailscale.",
		404: "The requested study item was not found.",
		409: "The study state changed. Refresh and try again.",
		429: "Too many requests. Try again shortly.",
		499: "The request was cancelled.",
		503: "The study service is unavailable. Check LearnHarness on your Mac.",
	};
	return Response.json({ error: messages[status] ?? "The study request failed." }, {
		status,
		headers: { "Cache-Control": "no-store" },
	});
}

/** Every remote handler emits only its explicit success projection and a
 * fixed error envelope. Local callers receive the handler's normal response. */
export async function iosScopedResponse(request: Request, handle: (remote: boolean) => Response | Promise<Response>): Promise<Response> {
	if (!isTailscaleRequest(request.headers)) return handle(false);
	try {
		const response = await withRestrictedProviderLogs(() => handle(true));
		if (!response.ok) return iosErrorResponse(response.status);
		response.headers.set("Cache-Control", "no-store, no-transform");
		return response;
	} catch {
		console.error("[tailscale] iOS API request failed.");
		return iosErrorResponse(500);
	}
}

function iosBlock({ id, goalId, skillId, type, minutes, deadlineAt, chatId }: TodayBlock) {
	return { id, goalId, skillId, type, minutes, deadlineAt, chatId };
}

export function iosToday({ queue, goals, progress }: TodayView) {
	return {
		queue: { localDate: queue.localDate, upcoming: queue.upcoming.map(iosBlock), done: queue.done.map(iosBlock) },
		goals: goals.map(({ id, title, course, skills, format }) => ({
			id, title, course,
			skills: skills.map(({ id, name, description, partLabels, order }) => ({ id, name, description, partLabels, order })),
			format: { parts: format.parts.map(({ itemType, itemCount }) => ({ itemType, itemCount })) },
		})),
		progress: progress.map(({ goalId, skills }) => ({
			goalId, skills: skills.map(({ skillId, status }) => ({ skillId, status })),
		})),
	};
}

export function iosLaunch(value: LaunchResult | null) {
	if (!value) return null;
	const { chatId, title, openingText, needsOpening } = value;
	return { chatId, title, openingText, needsOpening };
}

export function iosRehearsal({ id, items, result }: RehearsalView) {
	return {
		id,
		items: items.map((item) => ({
			id: item.id, kind: item.kind, question: item.question,
			choices: item.kind === "multiple-choice" ? item.choices : undefined,
		})),
		result: result && {
			score: result.score,
			verdicts: result.verdicts.map(({ itemId, correct, solution }) => ({ itemId, correct, solution })),
		},
	};
}

export function iosChat({ id, title, messages }: ChatRecord, turnInFlight: boolean, failed: boolean) {
	const failedCalls = failedOutputCallIds(messages);
	return {
		id, title, turnInFlight, hasMessages: messages.length > 0,
		turnError: failed ? IOS_TURN_ERROR : undefined,
		messages: messages.flatMap((message) => {
			if (message.role !== "user" && message.role !== "assistant") return [];
			if (message.role === "assistant" && message.stopReason === "error") return [];
			const text = userFacingTextOf(message.content, failedCalls).join("\n\n");
			return text ? [{ role: message.role, text }] : [];
		}),
	};
}

/** A fresh projector per subscription, including replays. Updates in the
 * native log are cumulative snapshots; only newly appended prose is sent. */
export function iosTurnProjector() {
	let emitted = "";
	let betweenMessages = false;
	let failed = false;
	return (event: TurnWireEvent) => {
		if (failed) return;
		if (event.type === "error" || (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error")) {
			failed = true;
			return { type: "error", errorText: IOS_TURN_ERROR };
		}
		if ((event.type !== "message_update" && event.type !== "message_end") || event.message.role !== "assistant") return;
		const message = event.message;
		if (message.stopReason === "error") return;
		const current = message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n\n");
		const suffix = current.startsWith(emitted) ? current.slice(emitted.length) : "";
		const text = suffix && betweenMessages && !emitted ? `\n\n${suffix}` : suffix;
		if (suffix) emitted = current;
		if (event.type === "message_end") {
			betweenMessages ||= emitted.length > 0;
			emitted = "";
		}
		if (text) return { type: "text_delta", text };
	};
}

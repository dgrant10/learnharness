import type { ChatRecord } from "../core/contracts.ts";
import { withRestrictedProviderLogs } from "../agent/provider-error-log.ts";
import { failedOutputCallIds, SEND_TO_USER_TOOL, userFacingTextOf } from "../core/native-messages.ts";
import { withoutSourceReferences } from "../core/study-goals/launch.ts";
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

/** Remote callers see a send_to_user reply only once its call has succeeded. */
function undeliveredCallIds(messages: ChatRecord["messages"]): ReadonlySet<string> {
	const delivered = new Set(messages.flatMap((message) =>
		message.role === "toolResult" && !message.isError ? [message.toolCallId] : []));
	const undelivered = new Set(failedOutputCallIds(messages));
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const id of sendToUserIds(message.content)) if (!delivered.has(id)) undelivered.add(id);
	}
	return undelivered;
}

export function iosChat({ id, title, messages }: ChatRecord, turnInFlight: boolean, failed: boolean) {
	const undelivered = undeliveredCallIds(messages);
	return {
		id, title, turnInFlight, hasMessages: messages.length > 0,
		turnError: failed ? IOS_TURN_ERROR : undefined,
		messages: messages.flatMap((message) => {
			if (message.role !== "user" && message.role !== "assistant") return [];
			if (message.role === "assistant" && message.stopReason === "error") return [];
			const visible = userFacingTextOf(message.content, undelivered).join("\n\n");
			const text = message.role === "user" ? withoutSourceReferences(visible) : visible;
			return text ? [{ role: message.role, text }] : [];
		}),
	};
}

type AssistantContent = Extract<Extract<TurnWireEvent, { type: "message_end" }>["message"], { role: "assistant" }>["content"];

const sendToUserIds = (content: AssistantContent) =>
	!Array.isArray(content) ? [] : content.flatMap((block) => block.type === "toolCall" && block.name === SEND_TO_USER_TOOL ? [block.id] : []);

/** A fresh projector per subscription, including replays. Updates in the
 * native log are cumulative snapshots; only newly appended prose is sent.
 * Deltas cannot be retracted, so a send_to_user reply and anything after it
 * wait for its tool result, matching what the stored transcript keeps. */
export function iosTurnProjector() {
	let emitted = "";
	let betweenMessages = false;
	let failed = false;
	let open: { content: AssistantContent; awaiting: Set<string> } | undefined;
	const failedCalls = new Set<string>();

	const append = (content: AssistantContent, awaiting: ReadonlySet<string>) => {
		const held = content.findIndex((block) => block.type === "toolCall" && awaiting.has(block.id));
		const current = userFacingTextOf(held < 0 ? content : content.slice(0, held), failedCalls).join("\n\n");
		const suffix = current.startsWith(emitted) ? current.slice(emitted.length) : "";
		const text = suffix && betweenMessages && !emitted ? `\n\n${suffix}` : suffix;
		if (suffix) emitted = current;
		if (text) return { type: "text_delta", text };
	};
	const close = (content: AssistantContent) => {
		const delta = append(content, new Set());
		betweenMessages ||= emitted.length > 0;
		emitted = "";
		open = undefined;
		return delta;
	};

	return (event: TurnWireEvent) => {
		if (failed) return;
		if (event.type === "error" || (event.type === "message_end" && event.message.role === "assistant" && event.message.stopReason === "error")) {
			failed = true;
			return { type: "error", errorText: IOS_TURN_ERROR };
		}
		if (event.type === "agent_end") {
			if (!open) return;
			for (const id of open.awaiting) failedCalls.add(id);
			return close(open.content);
		}
		if (event.type !== "message_update" && event.type !== "message_end") return;
		const message = event.message;
		if (message.role === "toolResult") {
			if (event.type !== "message_end" || !open?.awaiting.delete(message.toolCallId)) return;
			if (message.isError) failedCalls.add(message.toolCallId);
			return open.awaiting.size ? append(open.content, open.awaiting) : close(open.content);
		}
		if (message.role !== "assistant" || message.stopReason === "error") return;
		const calls = sendToUserIds(message.content);
		if (event.type === "message_update") return append(message.content, new Set(calls));
		if (message.stopReason === "aborted") for (const id of calls) failedCalls.add(id);
		else if (calls.length) {
			open = { content: message.content, awaiting: new Set(calls) };
			return append(open.content, open.awaiting);
		}
		return close(message.content);
	};
}

/**
 * Practice attempts → Study Goals evidence (pure, idempotent).
 *
 * Reads a Practice chat launched for one activity. Each cleanly posed
 * problem that is concluded (or dismissed) becomes one evidence row:
 *   attemptId = `${chatId}:${problemToolCallId}`
 *   skillId / goalId come from the activity (set at launch, never inferred)
 *   aided = rung !== null or outcome solvedWithHints
 *   firstAttempt = the conclude is the tutor's first reply after the
 *     learner's first submission on that problem: no assistant text, no
 *     other tool call and no further learner input sits between that
 *     first practice-thinking marker and the conclude call. Any
 *     back-and-forth makes it false; dismissed problems are false. This
 *     errs toward false, so it can delay Verified but never grant it.
 *   localDate = the conclude's logical day in the activity's zone.
 * recordedAt is derived from the conclude timestamp, so re-deriving the
 * same chat yields byte-identical rows.
 */
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import {
	PRACTICE_CONCLUDE_TOOL,
	practiceProblemForCall,
	type LhMarkerMessage,
	type LhMessage,
} from "../native-messages.ts";
import type { AttemptOutcome, StudyActivity, StudyEvidence } from "./contracts.ts";
import { logicalDate } from "./time.ts";

const OUTCOMES: readonly AttemptOutcome[] = ["solved", "solvedWithHints", "movedOn", "surrendered", "dismissed"];

interface Active {
	problemId: string;
	firstSubmission: boolean;
	broken: boolean;
}

export function evidenceFromPracticeChat(
	chatId: string,
	messages: readonly LhMessage[],
	activity: Pick<StudyActivity, "goalId" | "skillId" | "type" | "tz">,
	dayStartHour = 4,
): StudyEvidence[] {
	const clean = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role === "toolResult" && !(m as ToolResultMessage).isError) clean.add((m as ToolResultMessage).toolCallId);
	}
	const out: StudyEvidence[] = [];
	const seen = new Set<string>();
	let active = null as Active | null;
	const emit = (problemId: string, outcome: AttemptOutcome, rung: unknown, firstAttempt: boolean, at: number) => {
		const attemptId = `${chatId}:${problemId}`;
		if (seen.has(attemptId)) return;
		seen.add(attemptId);
		out.push({
			attemptId, goalId: activity.goalId, skillId: activity.skillId, activityType: activity.type,
			firstAttempt: outcome === "dismissed" ? false : firstAttempt,
			aided: (rung !== null && rung !== undefined) || outcome === "solvedWithHints",
			outcome, localDate: logicalDate(at, activity.tz, dayStartHour), tz: activity.tz,
			recordedAt: new Date(at).toISOString(),
		});
	};
	for (const m of messages) {
		const role = (m as { role?: string }).role;
		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			const problemCallId = (marker.details as { problemCallId?: unknown } | undefined)?.problemCallId;
			if (!active || problemCallId !== active.problemId) continue;
			if (marker.customType === "practice-thinking") {
				if (active.firstSubmission) active.broken = true;
				else active.firstSubmission = true;
			} else if (marker.customType === "problem-dismissed") {
				emit(active.problemId, "dismissed", null, false, marker.timestamp);
				active = null;
			}
			continue;
		}
		if (role === "user") {
			if (active?.firstSubmission) active.broken = true;
			continue;
		}
		if (role !== "assistant") continue;
		const assistant = m as AssistantMessage & { id: string };
		for (const [contentIndex, block] of assistant.content.entries()) {
			if (block.type === "text") {
				if (active?.firstSubmission && block.text.trim()) active.broken = true;
				continue;
			}
			if (block.type !== "toolCall") continue;
			if (block.name === PRACTICE_CONCLUDE_TOOL) {
				if (!clean.has(block.id) || !active) continue;
				const args = block.arguments as { outcome?: unknown; rung?: unknown };
				const outcome = OUTCOMES.includes(args.outcome as AttemptOutcome) ? (args.outcome as AttemptOutcome) : "movedOn";
				emit(active.problemId, outcome, args.rung, active.firstSubmission && !active.broken, assistant.timestamp);
				active = null;
				continue;
			}
			const occurrence = { messageId: assistant.id, contentIndex, toolCallId: block.id, toolName: block.name };
			if (clean.has(block.id) && practiceProblemForCall(messages, occurrence)) {
				active = { problemId: block.id, firstSubmission: false, broken: false };
				continue;
			}
			if (active?.firstSubmission) active.broken = true; // any other tool call between
		}
	}
	return out;
}

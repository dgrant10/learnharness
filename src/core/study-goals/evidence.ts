/**
 * Practice attempts → Study Goals evidence (pure, idempotent).
 *
 * Reads a Practice chat launched for one activity. Each cleanly posed
 * problem that is concluded (or dismissed) becomes one evidence row:
 *   attemptId = `${chatId}:${problemToolCallId}`
 *   skillId / goalId come from the activity (set at launch, never inferred)
 *   aided = rung !== null or outcome solvedWithHints
 *   firstAttempt = the conclude is the tutor's first reply after the
 *     learner's first submission on that problem. It is false when the
 *     learner sends anything else (another submission or a message) after
 *     that first submission, or when an EARLIER, separate tutor reply with
 *     visible text sits between the submission and the conclude. Text in
 *     the same reply as the conclude call (the verdict) and tool-only
 *     steps (e.g. reading a file) do not count. No submission at all, or a
 *     dismissal, is false. This errs toward false: it can delay Verified
 *     but never grant it wrongly.
 *   fingerprint = hash of the normalized posed statement (evidenceVersion 2).
 *     Rows carry skillCheck "unchecked": the skill is the launching block's.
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
import { STUDY_EVIDENCE_VERSION, type AttemptOutcome, type StudyActivity, type StudyEvidence } from "./contracts.ts";
import { problemFingerprint } from "./fingerprint.ts";
import { logicalDate } from "./time.ts";

const OUTCOMES: readonly AttemptOutcome[] = ["solved", "solvedWithHints", "movedOn", "surrendered", "dismissed"];

interface Active {
	problemId: string;
	fingerprint: string | undefined;
	firstSubmission: boolean;
	broken: boolean;
}

/** Every problem statement posed in a Practice chat. */
export function practiceStatements(messages: readonly LhMessage[]): string[] {
	return messages.flatMap((message) => {
		if ((message as { role?: string }).role !== "assistant") return [];
		const assistant = message as AssistantMessage & { id: string };
		return assistant.content.flatMap((block, contentIndex) => {
			if (block.type !== "toolCall") return [];
			const posed = practiceProblemForCall(messages, { messageId: assistant.id, contentIndex, toolCallId: block.id, toolName: block.name });
			const statement = (posed?.input as { statement?: unknown } | null | undefined)?.statement;
			return typeof statement === "string" ? [statement] : [];
		});
	});
}

export function evidenceFromPracticeChat(
	chatId: string,
	messages: readonly LhMessage[],
	activity: Pick<StudyActivity, "goalId" | "skillId" | "type" | "tz" | "recheck">,
	dayStartHour = 4,
): StudyEvidence[] {
	const clean = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role === "toolResult" && !(m as ToolResultMessage).isError) clean.add((m as ToolResultMessage).toolCallId);
	}
	const out: StudyEvidence[] = [];
	const seen = new Set<string>();
	let active = null as Active | null;
	const emit = (problemId: string, fingerprint: string | undefined, outcome: AttemptOutcome, rung: unknown, firstAttempt: boolean, at: number) => {
		const attemptId = `${chatId}:${problemId}`;
		if (seen.has(attemptId)) return;
		seen.add(attemptId);
		out.push({
			attemptId, goalId: activity.goalId, skillId: activity.skillId, activityType: activity.type,
			...(activity.recheck ? { recheck: true } : {}),
			firstAttempt: outcome === "dismissed" ? false : firstAttempt,
			aided: (rung !== null && rung !== undefined) || outcome === "solvedWithHints",
			outcome, localDate: logicalDate(at, activity.tz, dayStartHour), tz: activity.tz,
			recordedAt: new Date(at).toISOString(),
			evidenceVersion: STUDY_EVIDENCE_VERSION, ...(fingerprint ? { fingerprint } : {}), skillCheck: "unchecked",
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
				emit(active.problemId, active.fingerprint, "dismissed", null, false, marker.timestamp);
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
		// Text in the same reply as the conclude call is the verdict, not a
		// separate exchange: only an EARLIER reply with visible text counts.
		let visibleText = false;
		for (const [contentIndex, block] of assistant.content.entries()) {
			if (block.type === "text") {
				if (block.text.trim()) visibleText = true;
				continue;
			}
			if (block.type !== "toolCall") continue;
			if (block.name === PRACTICE_CONCLUDE_TOOL) {
				if (!clean.has(block.id) || !active) continue;
				const args = block.arguments as { outcome?: unknown; rung?: unknown };
				const outcome = OUTCOMES.includes(args.outcome as AttemptOutcome) ? (args.outcome as AttemptOutcome) : "movedOn";
				emit(active.problemId, active.fingerprint, outcome, args.rung, active.firstSubmission && !active.broken, assistant.timestamp);
				active = null;
				visibleText = false; // text after the conclude belongs to no open problem
				continue;
			}
			const occurrence = { messageId: assistant.id, contentIndex, toolCallId: block.id, toolName: block.name };
			const posed = clean.has(block.id) ? practiceProblemForCall(messages, occurrence) : null;
			if (posed) {
				const statement = (posed.input as { statement?: unknown } | null | undefined)?.statement;
				active = { problemId: block.id, fingerprint: problemFingerprint(statement), firstSubmission: false, broken: false };
				visibleText = false;
			}
		}
		// This reply did not conclude the open problem: if the learner had
		// already submitted and the tutor answered visibly, that is back-and-forth.
		if (active?.firstSubmission && visibleText) active.broken = true;
	}
	return out;
}

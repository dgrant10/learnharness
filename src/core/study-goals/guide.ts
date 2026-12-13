/**
 * The guided path (pure): the one best next step for an exam, and which new
 * topics still show as locked. It reads the same evidence and skill statuses
 * as the Today queue; locks are advice, any topic can still be launched.
 *
 * Order: drill a failed Mastery Exam topic, else the weakest topic of the latest practice exam, else finish the topic in progress (teach, then practice), else re-check a
 * passed topic that can become Verified today (or a rehearsal miss), else
 * teach the next new topic, else the usual re-check of a Verified topic.
 * Topics go in confirmed list order, heaviest first near the exam.
 */
import type { LhMessage } from "../native-messages.ts";
import type { ActivityType, StudyEvidence, StudyGoal, StudyGoalsRecord } from "./contracts.ts";
import { deadlineEpoch, examMissesFor, teachDatesFor } from "./scheduler.ts";
import { daysBetween, logicalDate } from "./time.ts";
import { isCleanSolve, skillProgress } from "./verification.ts";

export const GUIDE = {
	/** Correct, unaided, first-try answers on different problems that unlock the next topic. */
	unlockSolves: 2,
	/** Inside this window before the exam, topics go heaviest first. */
	heaviestFirstHours: 72,
	/** A Verified topic comes back after this many days. */
	verifiedRecheckDays: 2,
} as const;

export interface GuideStep {
	skillId: string;
	type: ActivityType;
	kind: "learn" | "practice" | "recheck" | "fix";
}

export interface GoalGuide {
	step: GuideStep | null;
	/** New topics beyond the current one, with the reason shown beside the lock. */
	locked: Record<string, string>;
	/** Correct answers still needed per topic; 0 = passed. */
	unlockLeft: Record<string, number>;
	allPassed: boolean;
}

/** Different problems solved cleanly. Pass one skill's rows. */
export function unlockSolves(rows: readonly StudyEvidence[]): number {
	const problems = new Set<string>();
	for (const row of rows) {
		// A v2 row with no fingerprint cannot be shown to be a different problem.
		const key = row.fingerprint ?? ((row.evidenceVersion ?? 0) >= 2 ? undefined : row.attemptId);
		if (key && isCleanSolve(row)) problems.add(key);
	}
	return problems.size;
}

/** A teaching check question answered correctly (probes do not count). */
export function teachCheckPassed(messages: readonly LhMessage[]): boolean {
	return messages.some((m) => {
		if ((m as { role?: string }).role !== "toolResult" || (m as { isError?: boolean }).isError) return false;
		const details = (m as { details?: { tool?: string; correct?: boolean } }).details;
		return (details?.tool === "quiz" || details?.tool === "explain") && details.correct === true;
	});
}

/** @param taught skill ids whose teaching chat has a correct check question.
 *  @param omitSkillId the topic the learner chose to move on from. */
export function goalGuide(
	record: StudyGoalsRecord,
	evidence: readonly StudyEvidence[],
	goal: StudyGoal,
	now: number,
	tz: string,
	taught: ReadonlySet<string>,
	omitSkillId?: string,
): GoalGuide {
	const today = logicalDate(now, tz, record.settings.dayStartHour);
	const deadlineAt = deadlineEpoch(goal);
	const near = deadlineAt !== null && deadlineAt - now <= GUIDE.heaviestFirstHours * 3_600_000;
	const own = evidence.filter((e) => e.goalId === goal.id);
	const snoozed = new Set(record.snoozes.filter((s) => s.goalId === goal.id && s.untilLocalDate > today).map((s) => s.skillId));
	const misses = new Set(record.rehearsalMisses?.[goal.id] ?? []);

	const path = [...goal.skills].sort((a, b) => (near ? b.weight - a.weight : 0) || a.order - b.order).map((skill) => {
		const examMisses = examMissesFor(record, goal.id, skill.id);
		const progress = skillProgress(skill.id, own, teachDatesFor(record, goal.id, skill.id), examMisses);
		// A failed exam topic is drilled until it has a clean solve today, then waits for tomorrow.
		const lastMiss = examMisses.map((miss) => miss.recordedAt).sort().at(-1);
		const fix = !!lastMiss && progress.status !== "verified"
			&& !own.some((e) => e.skillId === skill.id && e.localDate === today && e.recordedAt > lastMiss && isCleanSolve(e));
		const opened = record.activities.filter((a) => a.goalId === goal.id && a.skillId === skill.id && a.status === "open");
		const passed = progress.status === "verified" || unlockSolves(own.filter((e) => e.skillId === skill.id)) >= GUIDE.unlockSolves;
		return {
			skill, progress, passed, fix,
			left: passed ? 0 : GUIDE.unlockSolves - unlockSolves(own.filter((e) => e.skillId === skill.id)),
			started: progress.attempts > 0 || opened.length > 0,
			readyToPractice: progress.attempts > 0 || taught.has(skill.id) || opened.some((a) => a.type === "practice"),
		};
	});

	let step: GuideStep | null = null;
	const live = goal.status === "active" && !goal.scopeNeedsConfirmation && !(deadlineAt !== null && deadlineAt <= now);
	if (live) {
		const open = path.filter((t) => t.skill.id !== omitSkillId && !snoozed.has(t.skill.id));
		const current = open.find((t) => t.started && !t.passed);
		const due = open.find((t) => misses.has(t.skill.id))
			?? open.find((t) => t.passed && t.progress.status !== "verified" && !!t.progress.anchorLocalDate && t.progress.anchorLocalDate < today);
		const fresh = open.find((t) => !t.started && !t.passed);
		const stale = open.find((t) => t.progress.status === "verified" && !!t.progress.lastCleanLocalDate
			&& daysBetween(t.progress.lastCleanLocalDate, today) >= GUIDE.verifiedRecheckDays);
		const failed = open.find((t) => t.fix);
		const weak = (record.examWeak?.[goal.id] ?? []).map((id) => open.find((t) => t.skill.id === id && t.progress.status !== "verified")).find((t) => !!t);
		if (failed) step = { skillId: failed.skill.id, type: "practice", kind: "fix" };
		else if (weak) step = { skillId: weak.skill.id, type: "practice", kind: "fix" };
		else if (current) step = { skillId: current.skill.id, type: current.readyToPractice ? "practice" : "teach", kind: current.readyToPractice ? "practice" : "learn" };
		else if (due) step = { skillId: due.skill.id, type: "practice", kind: "recheck" };
		else if (fresh) step = { skillId: fresh.skill.id, type: "teach", kind: "learn" };
		else if (stale) step = { skillId: stale.skill.id, type: "practice", kind: "recheck" };
	}

	const after = step && path.find((t) => t.skill.id === step.skillId)!.skill.name;
	const locked = after
		? Object.fromEntries(path.filter((t) => !t.started && !t.passed && t.progress.status === "gap" && t.skill.id !== step!.skillId)
			.map((t) => [t.skill.id, `Unlocks after ${after}`]))
		: {};
	return {
		step, locked,
		unlockLeft: Object.fromEntries(path.map((t) => [t.skill.id, t.left])),
		allPassed: path.length > 0 && path.every((t) => t.passed),
	};
}

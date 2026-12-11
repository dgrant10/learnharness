/**
 * The Today queue and goal progress (pure projections).
 *
 * One queue across every active exam, within the daily budget:
 *  1. Exams whose confirmed deadline is within 48 hours each get their
 *     top block first, in deadline order (unless one already ran today).
 *  2. Everything else ranks by confirmed weight / max(1, days to deadline);
 *     undated goals use weight / 30 (no deadline boost). Ties: earlier
 *     deadline, then goal order, then skill order.
 *
 * Only confirmed future deadlines are scheduled; a past exam leaves Today.
 * Skips snooze a skill to a later logical date. Missed days need no repair:
 * the queue is recomputed from state for the current logical day, within
 * that day's budget. Verified skills return for short practice re-checks.
 */
import type {
	ActivityType,
	BlockReason,
	GoalProgress,
	StudyEvidence,
	StudyGoal,
	StudyGoalsRecord,
	TodayBlock,
	TodayQueue,
} from "./contracts.ts";
import { studySkillItemType } from "./launch.ts";
import { skillProgress } from "./verification.ts";
import { daysBetween, logicalDate, zonedEpoch } from "./time.ts";

const HOURS_48 = 48 * 3_600_000;
const HOURS_72 = 72 * 3_600_000;
const UNDATED_DAYS = 30;

export function blockId(localDate: string, goalId: string, skillId: string, type: ActivityType): string {
	return `${localDate}:${goalId}:${skillId}:${type}`;
}

export function deadlineEpoch(goal: Pick<StudyGoal, "deadline">): number | null {
	return goal.deadline ? zonedEpoch(goal.deadline.date, goal.deadline.time, goal.deadline.tz) : null;
}

export function teachDatesFor(record: StudyGoalsRecord, goalId: string, skillId: string) {
	// Only blocks whose chat exists count as taught (a crashed launch does not).
	return record.activities.filter((a) => a.goalId === goalId && a.skillId === skillId && a.type === "teach" && a.status === "open");
}

export function examMissesFor(record: StudyGoalsRecord, goalId: string, skillId: string) {
	return record.examMisses?.[goalId]?.filter((miss) => miss.skillId === skillId) ?? [];
}

export function goalProgress(record: StudyGoalsRecord, evidence: readonly StudyEvidence[], goal: StudyGoal, now: number): GoalProgress {
	const own = evidence.filter((e) => e.goalId === goal.id);
	const skills = goal.skills.map((s) => skillProgress(s.id, own, teachDatesFor(record, goal.id, s.id), examMissesFor(record, goal.id, s.id)));
	const verifiedIds = new Set(skills.filter((s) => s.status === "verified").map((s) => s.skillId));
	const deadlineAt = deadlineEpoch(goal);
	return {
		goalId: goal.id,
		verified: verifiedIds.size,
		total: goal.skills.length,
		verifiedWeight: goal.skills.filter((s) => verifiedIds.has(s.id)).reduce((sum, s) => sum + s.weight, 0),
		skills,
		deadlineAt,
		past: deadlineAt !== null && deadlineAt <= now,
	};
}

interface Candidate extends TodayBlock {
	priority: number;
	goalOrder: number;
	skillOrder: number;
}

export function buildToday(record: StudyGoalsRecord, evidence: readonly StudyEvidence[], now: number, tz: string, omit?: Pick<TodayBlock, "goalId" | "skillId">): TodayQueue {
	const settings = record.settings;
	const localDate = logicalDate(now, tz, settings.dayStartHour);
	const today = record.activities.filter((a) => a.localDate === localDate);
	const charged = today.filter((a) => a.status === "open" && a.charged !== false);
	const done: TodayBlock[] = today.flatMap((a) => {
		const goal = record.goals.find((g) => g.id === a.goalId);
		const deadlineAt = goal ? deadlineEpoch(goal) : null;
		if (a.status !== "open" || (deadlineAt !== null && deadlineAt <= now)) return [];
		return [{
			id: a.id, goalId: a.goalId, skillId: a.skillId, type: a.type, minutes: a.minutes,
			reason: a.recheck ? "recheck" : "review", recheck: a.recheck, deadlineAt, ...(a.chatId ? { chatId: a.chatId } : {}),
		}];
	});
	const usedMinutes = charged.reduce((sum, a) => sum + a.minutes, 0);
	const launchedToday = new Set(done.map((a) => `${a.goalId}:${a.skillId}`));
	const goalsDoneToday = new Set(charged.map((a) => a.goalId));
	const snoozed = new Set(record.snoozes.filter((s) => s.untilLocalDate > localDate).map((s) => `${s.goalId}:${s.skillId}`));

	const candidates: Candidate[] = [];
	record.goals.forEach((goal, goalOrder) => {
		if (goal.status !== "active" || goal.scopeNeedsConfirmation) return;
		const deadlineAt = deadlineEpoch(goal);
		if (deadlineAt !== null && deadlineAt <= now) return; // past exams leave Today
		const days = goal.deadline ? Math.max(1, daysBetween(localDate, goal.deadline.date)) : UNDATED_DAYS;
		const own = evidence.filter((e) => e.goalId === goal.id);
		for (const skill of goal.skills) {
			const key = `${goal.id}:${skill.id}`;
			if ((omit?.goalId === goal.id && omit.skillId === skill.id) || launchedToday.has(key) || snoozed.has(key)) continue;
			const teachDates = teachDatesFor(record, goal.id, skill.id);
			const examMisses = examMissesFor(record, goal.id, skill.id);
			const progress = skillProgress(skill.id, own, teachDates, examMisses);
			const rehearsalMiss = record.rehearsalMisses?.[goal.id]?.includes(skill.id)
				|| (examMisses.length > 0 && progress.status !== "verified");
			const recheck = progress.status === "verified";
			const goalDate = logicalDate(now, goal.deadline?.tz ?? goal.tz ?? tz, settings.dayStartHour);
			if (recheck && !rehearsalMiss && (!progress.lastCleanLocalDate || daysBetween(progress.lastCleanLocalDate, goalDate) < 2)) continue;
			const type: ActivityType = !rehearsalMiss && progress.status === "gap" && studySkillItemType(goal, skill) !== "multiple-choice" ? "teach" : "practice";
			const reason: BlockReason = recheck ? "recheck" : progress.status === "gap" ? "gap" : "review";
			const factor = rehearsalMiss ? 1.25 : recheck ? (deadlineAt !== null && deadlineAt - now <= HOURS_72 ? 0.5 : 0.25) : 1;
			candidates.push({
				id: blockId(localDate, goal.id, skill.id, type), goalId: goal.id, skillId: skill.id, type,
				minutes: 0, reason, deadlineAt, priority: skill.weight / days * factor, ...(recheck ? { recheck } : {}), goalOrder, skillOrder: skill.order,
			});
		}
	});
	candidates.sort((a, b) =>
		b.priority - a.priority ||
		(a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) ||
		a.goalOrder - b.goalOrder ||
		a.skillOrder - b.skillOrder);

	const urgentGoals = [...new Set(candidates
		.filter((c) => c.deadlineAt !== null && c.deadlineAt - now <= HOURS_48 && !goalsDoneToday.has(c.goalId))
		.sort((a, b) => a.deadlineAt! - b.deadlineAt! || a.goalOrder - b.goalOrder)
		.map((c) => c.goalId))];
	const first: Candidate[] = [];
	for (const goalId of urgentGoals) {
		const top = candidates.find((c) => c.goalId === goalId)!;
		first.push({ ...top, reason: "deadline48h" });
	}
	const firstIds = new Set(first.map((c) => c.id));
	const ordered = [...first, ...candidates.filter((c) => !firstIds.has(c.id))];

	const upcoming: TodayBlock[] = [];
	let remaining = settings.dailyMinutes - usedMinutes;
	for (const c of ordered) {
		const length = c.recheck ? settings.minBlockMinutes : settings.blockMinutes;
		const minutes = remaining >= length ? length : remaining >= settings.minBlockMinutes ? remaining : 0;
		if (minutes === 0) break;
		remaining -= minutes;
		const { priority: _p, goalOrder: _g, skillOrder: _s, ...block } = c;
		upcoming.push({ ...block, minutes });
	}
	return { localDate, tz, budgetMinutes: settings.dailyMinutes, usedMinutes, done, upcoming };
}

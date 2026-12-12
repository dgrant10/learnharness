/**
 * How ready an exam is (pure, browser-safe projection over goal progress).
 *
 * Buckets are the app's own skill statuses: Know it = Verified, Shaky =
 * Learning or Reopened, Not started = New. Percentages are shares of the
 * confirmed exam points. Only Know it counts toward ready and the status;
 * points in Shaky are shown separately as "in progress".
 */
import type { GoalProgress, SkillProgress, StudyGoal } from "./contracts.ts";
import { daysBetween, logicalDate } from "./time.ts";

/** Status thresholds. */
export const READINESS = {
	/** "Ready" at this share of points known. */
	readyPct: 100,
	/** Behind pace by more than this many points is red, otherwise amber. */
	redBehindPoints: 15,
	/** Behind at all inside this window before the exam is red. */
	urgentHours: 48,
} as const;

/**
 * "Typical student" is an ESTIMATE for encouragement, not measured data; the
 * UI must always label it so. On the readiness ring it is where a steady pace
 * to exam day would put them today (the same pace as the white tick), minus a
 * discount because most students cram late, held between floorPct and capPct
 * so it is never absurdly low or above a common finals average. On an exam
 * score it is a flat common class average for college finals.
 */
export const TYPICAL_STUDENT = {
	cramDiscount: 10,
	floorPct: 40,
	capPct: 70,
	classAveragePct: 70,
} as const;

/** Today's estimate on the readiness ring; null when there is no pace (undated or past). */
export function typicalStudentPct(expectedPct: number | null): number | null {
	if (expectedPct === null) return null;
	return Math.min(TYPICAL_STUDENT.capPct, Math.max(TYPICAL_STUDENT.floorPct, expectedPct - TYPICAL_STUDENT.cramDiscount));
}

export interface ReadinessTopic {
	skillId: string;
	name: string;
	weight: number;
	reopened: boolean;
	/** Shaky only: what it still needs to count as known. */
	hint?: string;
}

export interface Readiness {
	readyPct: number;
	inProgressPct: number;
	/** Where a linear pace from confirm day to exam day puts today; null when undated or past. */
	expectedPct: number | null;
	status: "ready" | "on-track" | "behind" | null;
	severity?: "amber" | "red";
	/** Behind only: fewest topics, heaviest first, that reach today's pace. */
	needTopics: number;
	daysLeft: number | null;
	past: boolean;
	know: ReadinessTopic[];
	shaky: ReadinessTopic[];
	notStarted: ReadinessTopic[];
}

const EPSILON = 1e-6;

function lockInHint(p: SkillProgress, today: string): string {
	if (!p.anchorLocalDate || p.anchorLocalDate < today) return "needs a clean first-try solve";
	return p.anchorMissed ? "missed today · clean solve tomorrow" : "clean solve tomorrow to lock in";
}

export function goalReadiness(
	goal: Pick<StudyGoal, "skills" | "deadline" | "createdAt">,
	progress: Pick<GoalProgress, "skills" | "deadlineAt">,
	now: number,
	tz: string,
	dayStartHour: number,
): Readiness {
	const today = logicalDate(now, tz, dayStartHour);
	const totalWeight = goal.skills.reduce((sum, s) => sum + s.weight, 0);
	// All-zero weights: every topic counts the same.
	const share = (weight: number) => (totalWeight > 0 ? (weight / totalWeight) * 100 : 100 / Math.max(1, goal.skills.length));

	const know: ReadinessTopic[] = [];
	const notStarted: ReadinessTopic[] = [];
	const shaky: Array<ReadinessTopic & { cleanRate: number }> = [];
	let readyPct = 0;
	let inProgressPct = 0;
	for (const skill of [...goal.skills].sort((a, b) => a.order - b.order)) {
		const p = progress.skills.find((x) => x.skillId === skill.id);
		const topic = { skillId: skill.id, name: skill.name, weight: skill.weight, reopened: p?.status === "reopened" };
		if (p?.status === "verified") {
			know.push(topic);
			readyPct += share(skill.weight);
		} else if (p && p.status !== "gap") {
			shaky.push({ ...topic, hint: lockInHint(p, today), cleanRate: p.attempts ? (p.cleanSolves ?? 0) / p.attempts : 0 });
			inProgressPct += share(skill.weight);
		} else {
			notStarted.push(topic);
		}
	}
	// Weakest first: reopened, then fewest clean solves per attempt, then heaviest.
	shaky.sort((a, b) => Number(b.reopened) - Number(a.reopened) || a.cleanRate - b.cleanRate || b.weight - a.weight);

	const past = progress.deadlineAt !== null && progress.deadlineAt <= now;
	let daysLeft: number | null = null;
	let expectedPct: number | null = null;
	if (goal.deadline && !past) {
		const zone = goal.deadline.tz;
		const goalToday = logicalDate(now, zone, dayStartHour);
		daysLeft = Math.max(0, daysBetween(goalToday, goal.deadline.date));
		const start = logicalDate(Date.parse(goal.createdAt), zone, dayStartHour);
		const total = daysBetween(start, goal.deadline.date);
		expectedPct = total > 0 ? Math.min(100, Math.max(0, (daysBetween(start, goalToday) / total) * 100)) : 100;
	}

	let status: Readiness["status"] = null;
	let severity: Readiness["severity"];
	let needTopics = 0;
	if (!past && goal.skills.length > 0) {
		if (readyPct >= READINESS.readyPct - EPSILON) status = "ready";
		else if (expectedPct !== null) {
			status = readyPct >= expectedPct - EPSILON ? "on-track" : "behind";
			if (status === "behind") {
				const urgent = progress.deadlineAt !== null && progress.deadlineAt - now <= READINESS.urgentHours * 3_600_000;
				severity = urgent || expectedPct - readyPct > READINESS.redBehindPoints ? "red" : "amber";
				let reached = readyPct;
				for (const topic of [...shaky, ...notStarted].sort((a, b) => b.weight - a.weight)) {
					if (reached >= expectedPct - EPSILON) break;
					reached += share(topic.weight);
					needTopics++;
				}
			}
		}
	}
	return {
		readyPct, inProgressPct, expectedPct, status, ...(severity ? { severity } : {}), needTopics, daysLeft, past,
		know, shaky: shaky.map(({ cleanRate: _rate, ...topic }) => topic), notStarted,
	};
}

/** The "+N%" cue between two readings; null when neither layer visibly grew. */
export function readinessGrowth(
	before: Pick<Readiness, "readyPct" | "inProgressPct">,
	after: Pick<Readiness, "readyPct" | "inProgressPct">,
): string | null {
	const ready = Math.round(after.readyPct) - Math.round(before.readyPct);
	if (ready > 0) return `+${ready}% ready`;
	const inProgress = Math.round(after.inProgressPct) - Math.round(before.inProgressPct);
	// Points leaving Know it land in progress; that is not growth.
	return ready === 0 && inProgress > 0 ? `+${inProgress}% in progress` : null;
}

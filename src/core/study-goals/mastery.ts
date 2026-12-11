/**
 * The Mastery Exam and achievements (pure, browser-safe): the exam's shape
 * per course, which topic each question is about, the pass bar, topic
 * medals, problem badges and the study streak.
 */
import type {
	ExamItemType,
	MasteryFormat,
	MasterySectionKind,
	MasteryTopicScore,
	SkillStatus,
	StudyActivity,
	ExamTime,
	StudyEvidence,
	StudyGoal,
	TopicMedal,
} from "./contracts.ts";
import { addDays, logicalDate } from "./time.ts";
import { isCleanSolve } from "./verification.ts";

export const MASTERY = {
	passScore: 0.8,
	topicScore: 0.7,
	minPerTopic: 2,
	badgeSolves: 3,
	badgeDays: 2,
} as const;

export const MASTERY_KINDS: readonly MasterySectionKind[] = ["true-false", "multiple-choice", "problem"];

const choiceMinutes = 2;
const problemMinutes = 10;
const section = (kind: MasterySectionKind, count: number, points: number) =>
	({ kind, count, points, minutesEach: kind === "problem" ? problemMinutes : choiceMinutes });

const COURSE_FORMATS: Array<[RegExp, MasteryFormat]> = [
	[/\bFIN\s*355\b/i, {
		sections: [section("true-false", 20, 40), section("multiple-choice", 30, 60)],
		notes: "All True/False and multiple choice, with several calculation questions. A True/False statement is true only if it is unconditionally true or it is false.",
	}],
	[/\bMGT\s*301\b/i, {
		sections: [section("multiple-choice", 22, 55), section("problem", 4, 45)],
		notes: "Multiple choice tests concepts. Open-response problems are quantitative, like the in-class assignments.",
	}],
	[/\bACT\s*301\b/i, {
		sections: [section("multiple-choice", 25, 75), section("problem", 3, 25)],
		notes: "Three short problems from Chapters 5 and 7, plus cumulative multiple choice.",
	}],
];

const DEFAULT_FORMAT: MasteryFormat = {
	sections: [section("multiple-choice", 20, 70), section("problem", 2, 30)],
	notes: "A mix of multiple choice and short open-response problems.",
};

export function masteryFormat(goal: Pick<StudyGoal, "title" | "course" | "mastery">): MasteryFormat {
	if (goal.mastery) return goal.mastery;
	const name = `${goal.course ?? ""} ${goal.title}`;
	return COURSE_FORMATS.find(([course]) => course.test(name))?.[1] ?? DEFAULT_FORMAT;
}

export function parseMasteryFormat(raw: unknown): MasteryFormat | { error: string } {
	const input = raw as { sections?: unknown; notes?: unknown } | null;
	if (!input || !Array.isArray(input.sections)) return { error: "Invalid Mastery Exam format" };
	const whole = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
	const sections: MasteryFormat["sections"] = [];
	for (const row of input.sections as Array<Record<string, unknown>>) {
		const kind = MASTERY_KINDS.find((candidate) => candidate === row?.kind);
		if (!kind || !whole(row.count, kind === "problem" ? 10 : 60) || !whole(row.minutesEach, 60)
			|| typeof row.points !== "number" || !(row.points > 0) || row.points > 1000) {
			return { error: "Mastery Exam: use 1-60 questions (10 open), 1-60 minutes each and points above 0" };
		}
		sections.push({ kind, count: row.count, points: row.points, minutesEach: row.minutesEach });
	}
	if (!sections.length) return { error: "The Mastery Exam needs at least one question" };
	return { sections, notes: typeof input.notes === "string" ? input.notes.trim().slice(0, 2000) : "" };
}

export interface MasterySlot {
	id: string;
	kind: MasterySectionKind;
	skillId: string;
	points: number;
}

/** D'Hondt: hand out `count` questions, each to the topic with most weight per question so far. */
function share(skills: ReadonlyArray<{ id: string; weight: number }>, have: Map<string, number>, count: number): string[] {
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const next = skills.reduce((best, skill) =>
			(skill.weight || 1) / ((have.get(skill.id) ?? 0) + 1) > (best.weight || 1) / ((have.get(best.id) ?? 0) + 1) ? skill : best);
		have.set(next.id, (have.get(next.id) ?? 0) + 1);
		out.push(next.id);
	}
	return out;
}

/** Which topic each question is about: sized by weight, at least 2 per topic,
 *  open problems on the topics a problem part covers. */
export function masterySlots(goal: Pick<StudyGoal, "title" | "course" | "mastery" | "format" | "skills">): MasterySlot[] {
	const skills = [...goal.skills].sort((a, b) => a.order - b.order);
	if (!skills.length) return [];
	const sections = masteryFormat(goal).sections.map((row) => ({ ...row }));
	const total = sections.reduce((sum, row) => sum + row.count, 0);
	const needed = skills.length * MASTERY.minPerTopic;
	const flexible = sections.find((row) => row.kind === "multiple-choice") ?? sections.find((row) => row.kind === "true-false") ?? sections[0]!;
	const openOnly = flexible.kind === "problem";
	if (total < needed) flexible.count += needed - total;

	const problemParts = new Set(goal.format.parts.filter((part) => part.itemType === "problem").map((part) => part.label.toLowerCase()));
	const takesProblems = (skill: (typeof skills)[number]) => (skill.itemType as ExamItemType | undefined) === "problem"
		|| skill.partLabels.some((label) => problemParts.has(label.toLowerCase()));
	const eligible = skills.filter(takesProblems);
	const have = new Map<string, number>();
	const problemCount = sections.filter((row) => row.kind === "problem").reduce((sum, row) => sum + row.count, 0);
	// With only open problems, every topic needs its two from them.
	const problems: string[] = [];
	if (openOnly) {
		for (let round = 0; round < MASTERY.minPerTopic; round++) {
			for (const skill of skills) {
				have.set(skill.id, round + 1);
				problems.push(skill.id);
			}
		}
	}
	problems.push(...share(openOnly || !eligible.length ? skills : eligible, have, Math.max(0, problemCount - problems.length)));
	problems.sort((a, b) => skills.findIndex((skill) => skill.id === a) - skills.findIndex((skill) => skill.id === b));

	let choiceCount = sections.filter((row) => row.kind !== "problem").reduce((sum, row) => sum + row.count, 0);
	const shortfall = skills.reduce((sum, skill) => sum + Math.max(0, MASTERY.minPerTopic - (have.get(skill.id) ?? 0)), 0);
	if (shortfall > choiceCount) {
		flexible.count += shortfall - choiceCount;
		choiceCount = shortfall;
	}
	const choices: string[] = [];
	for (const skill of skills) {
		while ((have.get(skill.id) ?? 0) < MASTERY.minPerTopic && choices.length < choiceCount) {
			have.set(skill.id, (have.get(skill.id) ?? 0) + 1);
			choices.push(skill.id);
		}
	}
	choices.push(...share(skills, have, choiceCount - choices.length));
	const position = (id: string) => skills.findIndex((skill) => skill.id === id);
	choices.sort((a, b) => position(a) - position(b));

	// True/False is spread evenly across the topics.
	const trueFalse = sections.filter((row) => row.kind === "true-false").reduce((sum, row) => sum + row.count, 0);
	const isTrueFalse = (i: number) => Math.floor(((i + 1) * trueFalse) / choices.length) > Math.floor((i * trueFalse) / choices.length);
	const points = (kind: MasterySectionKind) => {
		const rows = sections.filter((row) => row.kind === kind);
		return rows.reduce((sum, row) => sum + row.points, 0) / rows.reduce((sum, row) => sum + row.count, 0);
	};
	const slots: Array<Omit<MasterySlot, "id">> = [
		...choices.map((skillId, i) => ({ skillId, kind: isTrueFalse(i) ? "true-false" as const : "multiple-choice" as const })),
		...problems.map((skillId) => ({ skillId, kind: "problem" as const })),
	].sort((a, b) => MASTERY_KINDS.indexOf(a.kind) - MASTERY_KINDS.indexOf(b.kind))
		.map((slot) => ({ ...slot, points: points(slot.kind) }));
	return slots.map((slot, i) => ({ id: `q${i + 1}`, ...slot }));
}

export function masterySeconds(goal: Pick<StudyGoal, "title" | "course" | "mastery">, slots: readonly MasterySlot[]): number {
	const minutes = new Map(masteryFormat(goal).sections.map((row) => [row.kind, row.minutesEach]));
	return slots.reduce((sum, slot) => sum + (minutes.get(slot.kind) ?? choiceMinutes) * 60, 0);
}

const EPSILON = 1e-9;
const fraction = (value: number) => Math.round(value * 1000) / 1000;

/** Pass = 80% of all points AND 70% of every topic's points. Credit is 0..1 per question. */
export function scoreMastery(slots: readonly MasterySlot[], credits: Readonly<Record<string, number>>): { score: number; topics: MasteryTopicScore[]; passed: boolean } {
	const part = (rows: readonly MasterySlot[]) => rows.reduce((sum, slot) => sum + slot.points * (credits[slot.id] ?? 0), 0)
		/ rows.reduce((sum, slot) => sum + slot.points, 0);
	const score = fraction(part(slots));
	const topics = [...new Set(slots.map((slot) => slot.skillId))].map((skillId) => {
		const rows = slots.filter((slot) => slot.skillId === skillId);
		return { skillId, score: fraction(part(rows)), questions: rows.length };
	});
	return { score, topics, passed: score >= MASTERY.passScore - EPSILON && topics.every((topic) => topic.score >= MASTERY.topicScore - EPSILON) };
}

/** 3 clean first-try solves of different problems, on 2 or more days. Pass one topic's rows. */
export function problemBadge(rows: readonly StudyEvidence[]): boolean {
	const problems = new Set<string>();
	const days = new Set<string>();
	for (const row of rows) {
		const key = row.fingerprint ?? ((row.evidenceVersion ?? 0) >= 2 ? undefined : row.attemptId);
		if (!key || !isCleanSolve(row) || problems.has(key)) continue;
		problems.add(key);
		days.add(row.localDate);
	}
	return problems.size >= MASTERY.badgeSolves && days.size >= MASTERY.badgeDays;
}

/** @param rows one topic's evidence. @param passedInExam 70%+ in a passed Mastery Exam. */
export function topicMedal(rows: readonly StudyEvidence[], status: SkillStatus, passedInExam: boolean): TopicMedal | null {
	if (status === "verified") return passedInExam ? "gold" : "silver";
	return rows.some((row) => !row.historical && row.outcome !== "dismissed") ? "bronze" : null;
}

/** Consecutive days whose answered blocks and submitted exams reached the daily
 *  budget. Today not yet met does not break it. */
export function studyStreak(input: {
	activities: readonly StudyActivity[];
	examTime: readonly ExamTime[];
	budgetMinutes: number;
	now: number;
	tz: string;
	dayStartHour: number;
}): number {
	const minutes = new Map<string, number>();
	const add = (date: string, value: number) => minutes.set(date, (minutes.get(date) ?? 0) + value);
	for (const activity of input.activities) {
		if (activity.status === "open" && activity.charged !== false) add(activity.localDate, activity.minutes);
	}
	for (const exam of input.examTime) add(exam.localDate, exam.minutes);
	const met = (date: string) => (minutes.get(date) ?? 0) >= input.budgetMinutes;
	let day = logicalDate(input.now, input.tz, input.dayStartHour);
	if (!met(day)) day = addDays(day, -1);
	let streak = 0;
	while (met(day)) {
		streak++;
		day = addDays(day, -1);
	}
	return streak;
}

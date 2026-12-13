/**
 * Practice exam files (`*.exam.json`): parsing, grading and the evidence
 * they leave behind (pure, browser-safe, no disk, no model).
 *
 * The file format is documented in docs/practice-exams.md. Grading is
 * local and deterministic: every item is all-or-nothing.
 *
 * Effect on a goal (see skillEvidence): one row per skill the exam tests,
 * written through the same StudyEvidence path as chat practice, so skill
 * status, readiness, the guide and achievements all react without a
 * parallel scoring system.
 */
import type { StudyEvidence } from "./contracts.ts";
import { STUDY_EVIDENCE_VERSION } from "./contracts.ts";
import { problemFingerprint } from "./fingerprint.ts";
import { logicalDate } from "./time.ts";

export const PRACTICE_EXAM_SCHEMA_VERSION = 1;

/** A skill scoring at least this share of its points counts as one clean solve; below it is a miss. */
export const PRACTICE_EXAM_SKILL_PASS = 0.7;

export type PracticeItemType = "multiple_choice" | "select_all" | "true_false" | "fill_blank" | "numeric";

interface ItemBase {
	id: string;
	/** Display label such as "12" or "27". Several items may share one (parts of one problem). */
	number: string;
	prompt: string;
	points: number;
	/** A skill id on the matched Study Goal. */
	skill: string;
	/** Optional 1-based index into `sections`. Absent: assigned by cumulative points in item order. */
	section?: number;
	explanation?: string;
	/** Carried through for display only; never changes grading. */
	professorConfirmed?: boolean;
}
export interface ChoiceOption { key: string; text: string }
export type PracticeItem =
	| (ItemBase & { type: "multiple_choice"; options: ChoiceOption[]; answer: string })
	| (ItemBase & { type: "select_all"; options: ChoiceOption[]; answer: string[] })
	| (ItemBase & { type: "true_false"; answer: boolean })
	| (ItemBase & { type: "fill_blank"; acceptedAnswers: string[] })
	| (ItemBase & { type: "numeric"; answer: number; tolerance?: number; unit?: string });

export interface ReferenceTable { id: string; title: string; columns: string[]; rows: (string | number)[][] }

export interface PracticeExam {
	schemaVersion: number;
	/** Stable id: importing the same id again replaces the exam, attempts are kept. */
	id: string;
	course?: string;
	/** Matched against a goal's course (case-insensitive), then its title. Defaults to `course`. */
	goalMatch: string;
	title: string;
	timeLimitMinutes?: number;
	totalPoints: number;
	sections: { title: string; points: number }[];
	referenceTables: ReferenceTable[];
	items: PracticeItem[];
}

/** What the learner may type or pick for one item. */
export type PracticeAnswer = string | string[] | boolean;
export type PracticeAnswers = Record<string, PracticeAnswer>;

// ─── Parsing ────────────────────────────────────────────────────────────────

const TYPES: readonly PracticeItemType[] = ["multiple_choice", "select_all", "true_false", "fill_blank", "numeric"];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const POINT_SLACK = 0.5;

export type ParsedExam = { exam: PracticeExam; errors?: undefined } | { exam?: undefined; errors: string[] };

/** Validates raw JSON. Collects every problem so one import fixes them all. */
export function parsePracticeExam(raw: unknown): ParsedExam {
	const errors: string[] = [];
	if (!isRecord(raw)) return { errors: ["The file is not a JSON object."] };
	if (typeof raw.schemaVersion !== "number") errors.push("schemaVersion is required.");
	else if (raw.schemaVersion > PRACTICE_EXAM_SCHEMA_VERSION) errors.push(`schemaVersion ${raw.schemaVersion} is newer than this app understands (${PRACTICE_EXAM_SCHEMA_VERSION}).`);
	if (!isStr(raw.id) || !/^[a-zA-Z0-9_-]{1,100}$/.test(raw.id)) errors.push("id must be 1-100 letters, digits, - or _.");
	if (!isStr(raw.title)) errors.push("title is required.");
	const goalMatch = isStr(raw.goalMatch) ? raw.goalMatch : isStr(raw.course) ? raw.course : undefined;
	if (!goalMatch) errors.push("goalMatch (or course) is required.");
	if (typeof raw.totalPoints !== "number" || !(raw.totalPoints > 0)) errors.push("totalPoints must be a positive number.");
	if (raw.timeLimitMinutes !== undefined && !(typeof raw.timeLimitMinutes === "number" && raw.timeLimitMinutes > 0)) errors.push("timeLimitMinutes must be a positive number.");

	const sections: PracticeExam["sections"] = [];
	for (const [i, s] of (Array.isArray(raw.sections) ? raw.sections : []).entries()) {
		if (!isRecord(s) || !isStr(s.title) || typeof s.points !== "number") errors.push(`sections[${i}] needs a title and points.`);
		else sections.push({ title: s.title, points: s.points });
	}
	const referenceTables: ReferenceTable[] = [];
	for (const [i, t] of (Array.isArray(raw.referenceTables) ? raw.referenceTables : []).entries()) {
		if (!isRecord(t) || !isStr(t.id) || !isStr(t.title) || !Array.isArray(t.columns) || !Array.isArray(t.rows)) errors.push(`referenceTables[${i}] needs id, title, columns and rows.`);
		else referenceTables.push({ id: t.id, title: t.title, columns: t.columns.map(String), rows: t.rows.map((r) => (Array.isArray(r) ? r.map((c) => (typeof c === "number" ? c : String(c))) : [])) });
	}

	const items: PracticeItem[] = [];
	const ids = new Set<string>();
	if (!Array.isArray(raw.items) || raw.items.length === 0) errors.push("items must be a non-empty list.");
	for (const [i, item] of (Array.isArray(raw.items) ? raw.items : []).entries()) {
		const where = isRecord(item) && isStr(item.id) ? `item ${item.id}` : `items[${i}]`;
		if (!isRecord(item)) { errors.push(`${where} is not an object.`); continue; }
		const before = errors.length;
		if (!isStr(item.id)) errors.push(`${where} needs an id.`);
		else if (ids.has(item.id)) errors.push(`${where}: duplicate id.`);
		else ids.add(item.id);
		if (!isStr(item.prompt)) errors.push(`${where} needs a prompt.`);
		if (typeof item.points !== "number" || !(item.points > 0)) errors.push(`${where}: points must be positive.`);
		if (!isStr(item.skill)) errors.push(`${where} needs a skill.`);
		if (item.section !== undefined && !(Number.isInteger(item.section) && (item.section as number) >= 1 && (item.section as number) <= Math.max(1, sections.length))) errors.push(`${where}: section must be 1..${Math.max(1, sections.length)}.`);
		const type = item.type as PracticeItemType;
		if (!TYPES.includes(type)) { errors.push(`${where}: unknown type "${String(item.type)}".`); continue; }
		const options = (): ChoiceOption[] => {
			const list = Array.isArray(item.options) ? item.options : [];
			const out = list.flatMap((o) => (isRecord(o) && isStr(o.key) && typeof o.text === "string" ? [{ key: o.key, text: o.text }] : []));
			if (out.length < 2 || out.length !== list.length || new Set(out.map((o) => o.key)).size !== out.length) errors.push(`${where}: options need unique keys and text (at least 2).`);
			return out;
		};
		if (type === "multiple_choice") {
			const opts = options();
			if (!isStr(item.answer) || !opts.some((o) => o.key === item.answer)) errors.push(`${where}: answer must be one option key.`);
		} else if (type === "select_all") {
			const opts = options();
			const answer = item.answer;
			if (!Array.isArray(answer) || answer.length === 0 || !answer.every((a) => typeof a === "string" && opts.some((o) => o.key === a))) errors.push(`${where}: answer must be a non-empty list of option keys.`);
		} else if (type === "true_false") {
			if (typeof item.answer !== "boolean") errors.push(`${where}: answer must be true or false.`);
		} else if (type === "fill_blank") {
			if (!Array.isArray(item.acceptedAnswers) || item.acceptedAnswers.length === 0 || !item.acceptedAnswers.every((a) => isStr(a) && normalizeBlank(a) !== "")) errors.push(`${where}: acceptedAnswers must be a non-empty list of text.`);
		} else {
			if (typeof item.answer !== "number" || !Number.isFinite(item.answer)) errors.push(`${where}: answer must be a number.`);
			if (item.tolerance !== undefined && !(typeof item.tolerance === "number" && item.tolerance >= 0)) errors.push(`${where}: tolerance must be 0 or more.`);
		}
		if (errors.length === before) {
			items.push({
				...(item as unknown as PracticeItem),
				number: typeof item.number === "number" ? String(item.number) : isStr(item.number) ? item.number.trim().replace(/\.+$/, "") : String(i + 1),
				...(type === "multiple_choice" || type === "select_all" ? { options: options() } : {}),
			} as PracticeItem);
		}
	}
	if (errors.length === 0) {
		const sum = items.reduce((n, item) => n + item.points, 0);
		if (Math.abs(sum - (raw.totalPoints as number)) > POINT_SLACK) errors.push(`Item points add up to ${round(sum)} but totalPoints is ${String(raw.totalPoints)}.`);
	}
	if (errors.length) return { errors };
	return {
		exam: {
			schemaVersion: raw.schemaVersion as number, id: raw.id as string, goalMatch: goalMatch!,
			...(isStr(raw.course) ? { course: raw.course } : {}), title: raw.title as string,
			...(typeof raw.timeLimitMinutes === "number" ? { timeLimitMinutes: raw.timeLimitMinutes } : {}),
			totalPoints: raw.totalPoints as number, sections, referenceTables,
			items,
		},
	};
}

// ─── Text cleanup and sections ──────────────────────────────────────────────

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

/** Prompt text for display: a blank marker becomes ____, other tags are dropped. */
export function plainText(text: string): string {
	return text
		.replace(/<span[^>]*class="[^"]*\bbl\b[^"]*"[^>]*>/gi, "_____")
		.replace(/<\/?[a-z][^>]*>/gi, "")
		.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (e) => ENTITIES[e] ?? e);
}

/** Section index (0-based) of each item, by `section` or by cumulative points in item order. */
export function sectionIndexes(exam: Pick<PracticeExam, "sections" | "items">): Map<string, number> {
	const out = new Map<string, number>();
	if (exam.sections.length === 0) {
		for (const item of exam.items) out.set(item.id, 0);
		return out;
	}
	let index = 0;
	let before = 0;
	let bound = exam.sections[0]!.points;
	for (const item of exam.items) {
		// A section is full once its points are reached (with slack for rounded per-item points).
		while (item.section === undefined && index < exam.sections.length - 1 && before >= bound - 0.01 * Math.max(1, bound)) {
			index++;
			bound += exam.sections[index]!.points;
		}
		out.set(item.id, item.section !== undefined ? item.section - 1 : index);
		before += item.points;
	}
	return out;
}

// ─── Grading ────────────────────────────────────────────────────────────────

/** Case-insensitive, punctuation and repeated spaces collapsed to single spaces. */
export function normalizeBlank(text: string): string {
	return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** A typed number: $, commas, spaces, %, the unit and (x) negatives are tolerated. */
export function parseNumber(text: string, unit?: string): number | null {
	let s = text.normalize("NFKC").trim();
	if (unit && s.toLowerCase().endsWith(unit.trim().toLowerCase())) s = s.slice(0, s.length - unit.trim().length);
	if (unit && s.toLowerCase().startsWith(unit.trim().toLowerCase())) s = s.slice(unit.trim().length);
	s = s.replace(/[$€£\s,%]/g, "").replace(/^\((.*)\)$/, "-$1");
	if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
	const n = Number(s);
	return Number.isFinite(n) ? n : null;
}

export function isItemCorrect(item: PracticeItem, given: PracticeAnswer | undefined): boolean {
	if (given === undefined) return false;
	switch (item.type) {
		case "multiple_choice": return typeof given === "string" && given.trim().toLowerCase() === item.answer.toLowerCase();
		case "select_all": {
			if (!Array.isArray(given)) return false;
			const picked = new Set(given.map((k) => k.toLowerCase()));
			const wanted = new Set(item.answer.map((k) => k.toLowerCase()));
			return picked.size === wanted.size && [...wanted].every((k) => picked.has(k));
		}
		case "true_false": return typeof given === "boolean" && given === item.answer;
		case "fill_blank": {
			if (typeof given !== "string") return false;
			const typed = normalizeBlank(given);
			return typed !== "" && item.acceptedAnswers.some((a) => normalizeBlank(a) === typed);
		}
		case "numeric": {
			if (typeof given !== "string") return false;
			const n = parseNumber(given, item.unit);
			return n !== null && Math.abs(n - item.answer) <= (item.tolerance ?? 0) + 1e-9;
		}
	}
}

function showAnswer(item: PracticeItem, value: PracticeAnswer | undefined): string {
	if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return "";
	const label = (key: string) => {
		const text = "options" in item ? item.options.find((o) => o.key.toLowerCase() === key.toLowerCase())?.text : undefined;
		return text === undefined ? key : `${key}. ${plainText(text)}`;
	};
	if (typeof value === "boolean") return value ? "True" : "False";
	if (Array.isArray(value)) return value.map(label).join("; ");
	if (item.type === "multiple_choice") return label(value);
	return value;
}

export function expectedAnswer(item: PracticeItem): string {
	if (item.type === "fill_blank") return item.acceptedAnswers.join(" / ");
	if (item.type === "numeric") return `${item.unit === "$" ? "$" : ""}${item.answer}${item.unit && item.unit !== "$" ? ` ${item.unit}` : ""}${item.tolerance ? ` (±${item.tolerance})` : ""}`;
	return showAnswer(item, item.answer);
}

export interface GradedItem {
	id: string;
	number: string;
	section: number;
	skill: string;
	type: PracticeItemType;
	prompt: string;
	points: number;
	earned: number;
	correct: boolean;
	answered: boolean;
	given: string;
	expected: string;
	explanation?: string;
}
export interface GradeBucket { earned: number; points: number; correct: number; items: number }
export interface ExamGrade {
	earned: number;
	total: number;
	/** 0..1 of the item points. */
	fraction: number;
	items: GradedItem[];
	sections: (GradeBucket & { title: string })[];
	skills: (GradeBucket & { skillId: string })[];
}

const round = (n: number) => Math.round(n * 100) / 100;

export function gradeExam(exam: PracticeExam, answers: PracticeAnswers): ExamGrade {
	const sectionOf = sectionIndexes(exam);
	const items: GradedItem[] = exam.items.map((item) => {
		const given = answers[item.id];
		const correct = isItemCorrect(item, given);
		const text = showAnswer(item, given);
		return {
			id: item.id, number: item.number, section: sectionOf.get(item.id) ?? 0, skill: item.skill, type: item.type,
			prompt: plainText(item.prompt), points: item.points, earned: correct ? item.points : 0, correct, answered: text !== "",
			given: text, expected: expectedAnswer(item), ...(item.explanation ? { explanation: plainText(item.explanation) } : {}),
		};
	});
	const bucket = (rows: GradedItem[]): GradeBucket => ({
		earned: round(rows.reduce((n, r) => n + r.earned, 0)), points: round(rows.reduce((n, r) => n + r.points, 0)),
		correct: rows.filter((r) => r.correct).length, items: rows.length,
	});
	const itemPoints = items.reduce((n, r) => n + r.points, 0);
	const earnedRaw = items.reduce((n, r) => n + r.earned, 0);
	const fraction = itemPoints > 0 ? earnedRaw / itemPoints : 0;
	const sectionTitles = exam.sections.length ? exam.sections.map((s) => s.title) : ["All questions"];
	return {
		// The score is out of the file's totalPoints (per-item points may be rounded).
		earned: round(fraction * exam.totalPoints), total: exam.totalPoints, fraction, items,
		sections: sectionTitles.map((title, i) => ({ title, ...bucket(items.filter((r) => r.section === i)) })),
		skills: [...new Set(items.map((r) => r.skill))].map((skillId) => ({ skillId, ...bucket(items.filter((r) => r.skill === skillId)) })),
	};
}

// ─── Effect on a goal ───────────────────────────────────────────────────────

export type SkillOutcome = "clean" | "miss";

export function skillOutcome(bucket: Pick<GradeBucket, "earned" | "points">): SkillOutcome {
	return bucket.points > 0 && bucket.earned / bucket.points >= PRACTICE_EXAM_SKILL_PASS - 1e-9 ? "clean" : "miss";
}

/** Skills under the pass line in an attempt, weakest first. */
export function weakSkills(grade: Pick<ExamGrade, "skills">): string[] {
	return grade.skills.filter((s) => skillOutcome(s) === "miss").sort((a, b) => a.earned / a.points - b.earned / b.points).map((s) => s.skillId);
}

/**
 * One StudyEvidence row per tested skill, through the ordinary evidence path:
 *  - skill at 70%+ of its exam points: one clean solve (solved, first try, unaided);
 *  - below 70%: one miss (reopens a Verified skill and moves its anchor to today).
 * The row's fingerprint is the exam and skill, so a retake of the same exam
 * is the same "problem": it can lower a skill (miss) but never verifies one.
 * Verification itself is unchanged: it still needs a clean solve on a later
 * logical day than the skill's anchor, so an exam alone never maxes a skill
 * that was not already in progress.
 */
export function skillEvidence(input: {
	examId: string; attemptId: string; goalId: string; grade: Pick<ExamGrade, "skills">; submittedAt: number; tz: string; dayStartHour: number;
}): StudyEvidence[] {
	const localDate = logicalDate(input.submittedAt, input.tz, input.dayStartHour);
	return input.grade.skills.map((skill): StudyEvidence => {
		const clean = skillOutcome(skill) === "clean";
		return {
			attemptId: `exam:${input.attemptId}:${skill.skillId}`, goalId: input.goalId, skillId: skill.skillId, activityType: "practice",
			firstAttempt: true, aided: false, outcome: clean ? "solved" : "movedOn", localDate, tz: input.tz,
			recordedAt: new Date(input.submittedAt).toISOString(), evidenceVersion: STUDY_EVIDENCE_VERSION,
			fingerprint: problemFingerprint(`practice-exam ${input.examId} ${skill.skillId}`),
		};
	});
}

// ─── Stored shapes ──────────────────────────────────────────────────────────

export interface PracticeAttempt {
	id: string;
	startedAt: string;
	submittedAt: string;
	localDate: string;
	tz: string;
	seconds: number;
	grade: ExamGrade;
	flagged: string[];
	/** Skill ids whose row this attempt wrote, with the outcome. */
	effects: { skillId: string; outcome: SkillOutcome }[];
}
export interface PracticeDraft {
	answers: PracticeAnswers;
	flagged: string[];
	/** Index of the item on screen. */
	at: number;
	startedAt: string;
	updatedAt: string;
}
export interface StoredPracticeExam {
	exam: PracticeExam;
	importedAt: string;
	attempts: PracticeAttempt[];
	draft?: PracticeDraft;
}
/** data/study-goals/practice-exams/<goalId>.json */
export interface StoredPracticeExams {
	goalId: string;
	exams: StoredPracticeExam[];
}

/** What the exam screen may see before submitting: no answers or explanations. */
export function publicExam(exam: PracticeExam) {
	const sectionOf = sectionIndexes(exam);
	return {
		id: exam.id, title: exam.title, timeLimitMinutes: exam.timeLimitMinutes, totalPoints: exam.totalPoints,
		sections: exam.sections, referenceTables: exam.referenceTables,
		items: exam.items.map((item) => ({
			id: item.id, number: item.number, type: item.type, prompt: plainText(item.prompt), points: item.points, skill: item.skill,
			section: sectionOf.get(item.id) ?? 0,
			...("options" in item ? { options: item.options.map((o) => ({ key: o.key, text: plainText(o.text) })) } : {}),
			...(item.type === "numeric" && item.unit ? { unit: item.unit } : {}),
		})),
	};
}
export type PublicExam = ReturnType<typeof publicExam>;
export type PublicItem = PublicExam["items"][number];

export interface PracticeExamSummary {
	id: string;
	title: string;
	totalPoints: number;
	items: number;
	timeLimitMinutes?: number;
	inProgress: boolean;
	attempts: { id: string; submittedAt: string; earned: number; total: number }[];
}

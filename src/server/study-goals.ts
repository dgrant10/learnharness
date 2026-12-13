/**
 * The Study Goals service: intake → proposal → confirmation → Today queue →
 * launched blocks → evidence. It coordinates; it never switches agents
 * inside a chat, never edits tutor prompts, and never writes the graph.
 *
 * Each block opens ONE chat of a fixed kind (teach | practice); the
 * learner-visible opening text is returned for the browser's ordinary
 * opening-prompt hand-over. Evidence is read back from Practice chats on
 * turn settlement, before a chat is deleted, and on every Today read
 * (idempotent by attemptId), so it survives chat deletion.
 *
 * Crash safety: a launch writes its activity (status "launching") BEFORE
 * creating the chat, then records the chat id. Relaunching the same block
 * resumes: an open activity returns its chat; a launching one creates the
 * chat it never got. A crash between chat creation and the second write
 * leaves one empty chat with no recorded id; on startup, on every Today read
 * and before each launch, that chat is adopted (same title and kind, created
 * at or after launchedAt, empty, unlinked), so no second chat is created.
 * Deletes of linked chats are journaled (store/delete-journal.ts) and
 * finished on the next start (server/chats.ts recoverPendingChatDeletions).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type { ChatKind, ChatRecord, ChatSettings, ChatSummary } from "../core/contracts/chat.ts";
import { iosErrorResponse } from "./ios-api.ts";
import { nativeInputCause, type LhMessage } from "../core/native-messages.ts";
import {
	PROPOSAL_PARSER_VERSION,
	PROPOSAL_SCHEMA_VERSION,
	activityOpeningText,
	activityTitle,
	addDays,
	blockId,
	dueAtInZone,
	buildToday,
	evidenceFromPracticeChat,
	gradeExam,
	parsePracticeExam,
	publicExam,
	skillEvidence,
	skillOutcome,
	weakSkills,
	type PracticeAnswer,
	type PracticeAnswers,
	type PracticeAttempt,
	type PracticeExamSummary,
	type StoredPracticeExam,
	goalProgress,
	goalGuide,
	teachCheckPassed,
	type GoalGuide,
	isAnswerKeyPath,
	isSuspiciousStudySourceName,
	isStudyAnswerKeyName,
	isEligibleStudySource,
	teachDatesFor,
	isCleanSolve,
	studySkillItemType,
	isValidTimeZone,
	logicalDate,
	parseCanvasManifest,
	parseConfirmation,
	sanitizeProposal,
	skillProgress,
	type ActivityType,
	MASTERY,
	masterySlots,
	masterySeconds,
	problemBadge,
	problemFingerprint,
	studyStreak,
	topicMedal,
	goalReadiness,
	practiceStatements,
	type CanvasManifestSummary,
	type ExamMiss,
	type TopicMedal,
	type MasterySummary,
	type GoalProgress,
	type ProposalRecord,
	type RehearsalView,
	type StudyActivity,
	type StudyEvidence,
	type StudyGoal,
	type StudyGoalsRecord,
	type StudySettings,
	type StudySource,
	type StudySourceKind,
	type TodayQueue,
} from "../core/study-goals/index.ts";
import { FAILURE_MESSAGES, FAILURE_STATUS, classifyFailure } from "../core/failure-messages.ts";
import type { PiEngine } from "../agent/models.ts";
import { proposeExamScope, type ProposerSource } from "../agent/subagents/goal-proposer.ts";
import { takeRecoveryNotices } from "../store/delete-journal.ts";
import { studyGoalsStore, type StudyGoalsStore } from "../store/study-goals.ts";
import { completeRehearsalAnswers, generateRehearsal, gradeRehearsal, rehearsalView,
	rehearsalExpired,
	rehearsalQuestionCount, examSeconds, generateMastery, gradeMastery, type StoredMastery, type StoredRehearsal } from "./study-rehearsal.ts";
import { serverNow } from "./clock.ts";
import { stores } from "./stores.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing } from "../core/settings.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";

export class StudyGoalsError extends Error {
	constructor(message: string, readonly status: number, readonly code = "study_goals_error", readonly envelope?: unknown) {
		super(message);
		this.name = "StudyGoalsError";
	}
}

/** Bounds shared with notes import. */
export const STUDY_IMPORT_MAX_BYTES = 25 * 1024 * 1024;
const MAX_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const TEXT_EXT = /\.(md|markdown|txt)$/i;
const PDF_EXT = /\.pdf$/i;

type PdfResult =
	| { kind: "unreadable" }
	| { kind: "too-long" }
	| { kind: "converted"; text: string };

export interface StudyGoalsDeps {
	store: StudyGoalsStore;
	chats: {
		getChat(id: string): Pick<ChatRecord, "id" | "messages" | "kind"> | null;
		createChat(title: string, kind?: "practice"): Pick<ChatRecord, "id" | "title">;
		/** Used only to adopt the empty chat a crashed launch created. */
		listChats(): Pick<ChatSummary, "id" | "title" | "createdAt" | "kind" | "messageCount">[];
		/** Stamp the new chat's model settings (the strong-slot birth stamp). */
		stampSettings(chatId: string): void;
	};
	/** The goalProposer engine (cheap slot), or a refusal. Read fresh per run. */
	proposerEngine(): Promise<PiEngine | { refused: StudyGoalsError }>;
	/** One-time notices for the learner (e.g. an interrupted delete finished at startup). Each call clears them. */
	takeNotices?(): string[];
	convertPdf(bytes: Uint8Array): Promise<PdfResult>;
	/** Resolve a learner path through the file-access policy, or throw. */
	resolveLearnerPath(p: string): string;
	onUsage?(usage: Usage, model: string): void;
	/** How long the proposer may run before it is aborted (default 60 s). */
	proposerTimeoutMs?: number;
}

/** The proposer is a cheap-slot call; a stalled provider must not hold the request open. */
export const PROPOSER_TIMEOUT_MS = 60_000;

/** Shown on Today while a practice session's progress could not be saved; cleared when a read retries it. */
export const EVIDENCE_CAPTURE_WARNING = "Couldn't save progress from a practice session. It will be retried the next time Today loads.";

/** A classified provider failure (timeout, rate limit, network, auth) as a short, detail-free StudyGoalsError. Anything else passes through. */
export function asLearnerFailure(err: unknown): unknown {
	if (err instanceof StudyGoalsError || (err instanceof Error && err.name === "AbortError")) return err;
	const kind = classifyFailure(err);
	return kind ? new StudyGoalsError(FAILURE_MESSAGES[kind], FAILURE_STATUS[kind], `provider_${kind.replace("-", "_")}`) : err;
}

export interface IntakeFile {
	name: string;
	bytes: Uint8Array;
}

export interface IntakeResult {
	sources: StudySource[];
	refused: Array<{ name: string; error: string }>;
	canvas?: Pick<CanvasManifestSummary, "exam" | "course" | "skippedAnswerKeys">;
	/** Names of files skipped because an earlier file in the same request had identical content. */
	duplicates: string[];
}

export interface TodayView {
	queue: TodayQueue;
	practiceExams: Record<string, PracticeExamSummary[]>;
	goals: StudyGoal[];
	progress: GoalProgress[];
	settings: StudySettings;
	sources: StudySource[];
	/** Short notices for the learner, e.g. a failed evidence capture awaiting retry. */
	warnings: string[];
	/** One-time notices; shown once, then gone. */
	notices: string[];
	rehearsals: Record<string, { available: boolean; inProgress: boolean; score?: number; questions: number }>;
	mastery: Record<string, MasterySummary>;
	achievements: Record<string, { medals: Record<string, TopicMedal>; badges: string[] }>;
	/** Consecutive days that met the daily minutes. */
	streak: number;
	/** The one next step and the locks, per goal. */
	guides: Record<string, GoalGuide>;
}

export interface LaunchResult {
	activity: StudyActivity;
	chatId: string;
	title: string;
	openingText: string;
	/** False when an existing activity's chat was resumed. */
	created: boolean;
	/** True when the chat has no messages yet: the browser should hand over openingText. */
	needsOpening: boolean;
}

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

export function proposalKeyFor(sourceIds: readonly string[]): string {
	return sha256(`p${PROPOSAL_PARSER_VERSION}:s${PROPOSAL_SCHEMA_VERSION}:${[...new Set(sourceIds)].sort().join(",")}`).slice(0, 40);
}

function newGoalId(): string {
	return `goal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** The goal's zone: its confirmed deadline zone, else the zone it was confirmed in. */
function goalTimeZone(goal: StudyGoal): string {
	return goal.deadline?.tz ?? goal.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Header lines for the Canvas due date: the manifest's own text (offset kept) plus the same instant in the learner's zone. */
function dueLines(dueAt: string | null, tz: string | undefined): string[] {
	if (!dueAt) return [];
	const zone = tz && isValidTimeZone(tz) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
	const local = dueAtInZone(dueAt, zone);
	return local ? [`Due (Canvas): ${local} ${zone} (manifest: ${dueAt})`] : [`Due (Canvas): ${dueAt}`];
}

function requireTz(tz: string): string {
	if (!tz || !isValidTimeZone(tz)) throw new StudyGoalsError("Unknown time zone", 400);
	return tz;
}

export function createStudyGoalsService(deps: StudyGoalsDeps) {
	const { store } = deps;

	function upsertSource(source: StudySource, text: string): StudySource {
		let saved = source;
		store.update((r) => {
			const existing = r.sources.find((s) => s.id === source.id);
			if (existing) {
				// A learner can correct a quarantined filename by re-importing
				// the same bytes under a name eligible for study.
				if (existing.excluded && isStudyAnswerKeyName(existing.name) && isEligibleStudySource(source)) {
					existing.name = source.name;
					existing.excluded = false;
				}
				saved = existing;
			}
			else r.sources.push(source);
		});
		if (saved === source || store.readSourceText(source.id) === null) store.writeSourceText(source.id, text);
		return saved;
	}

	async function readIntakeText(name: string, bytes: Uint8Array): Promise<{ kind: StudySourceKind; text: string } | { error: string }> {
		if (bytes.byteLength > STUDY_IMPORT_MAX_BYTES) return { error: "Too big. Max 25 MB." };
		const isPdf = PDF_MAGIC.every((b, i) => bytes[i] === b);
		if (isPdf || PDF_EXT.test(name)) {
			if (!isPdf) return { error: "This file isn't a PDF." };
			// A copy: the converter may transfer (detach) the buffer it is given.
			const pdf = await deps.convertPdf(bytes.slice());
			if (pdf.kind === "unreadable") return { error: "Could not open this PDF." };
			if (pdf.kind === "too-long") return { error: "Too long. Max 1,000 pages." };
			if (!pdf.text.trim()) return { error: "No text found (OCR is not supported)." };
			return { kind: "pdf", text: pdf.text };
		}
		if (!TEXT_EXT.test(name)) return { error: "Use PDF, Markdown or text files." };
		if (bytes.subarray(0, 8192).includes(0)) return { error: "This file isn't plain text." };
		return { kind: /\.txt$/i.test(name) ? "text" : "markdown", text: new TextDecoder().decode(bytes) };
	}

	function chatEvidence(chatId: string, record: StudyGoalsRecord): StudyEvidence[] {
		const chat = deps.chats.getChat(chatId);
		if (!chat) return [];
		const rows: StudyEvidence[] = [];
		for (const a of record.activities) {
			if (a.chatId !== chatId || a.type !== "practice") continue;
			rows.push(...evidenceFromPracticeChat(chatId, chat.messages as LhMessage[], a, record.settings.dayStartHour));
		}
		for (const h of record.historical) {
			if (h.chatId !== chatId) continue;
			const goal = record.goals.find((g) => g.id === h.goalId);
			if (!goal) continue;
			const tz = goalTimeZone(goal);
			rows.push(...evidenceFromPracticeChat(chatId, chat.messages as LhMessage[], { goalId: h.goalId, skillId: h.skillId, type: "practice", tz }, record.settings.dayStartHour)
				.map((e) => ({ ...e, attemptId: `${e.attemptId}:historical:${h.goalId}:${h.skillId}`, historical: true as const })));
		}
		return rows;
	}

	/** Chats whose evidence could not be saved on the last attempt; each Today read retries them. */
	const captureFailures = new Set<string>();
	const rehearsalStarts = new Map<string, Promise<StoredRehearsal>>();
	const rehearsalSubmits = new Map<string, Promise<StoredRehearsal>>();
	const getEngine = async () => {
		const engine = await deps.proposerEngine();
		if ("refused" in engine) throw engine.refused;
		return engine;
	};
	const rehearsalSummary = (rehearsal: StoredRehearsal | null) => {
		if (!rehearsal?.result) return rehearsal?.previous;
		const missed = new Set(rehearsal.result.verdicts.filter((row) => !row.correct).map((row) => row.itemId));
		return { score: rehearsal.result.score, submittedAt: rehearsal.result.submittedAt, missedSkillIds: rehearsal.items.filter((item) => missed.has(item.id)).map((item) => item.skillId) };
	};
	const supportsRehearsal = (goal: StudyGoal) => goal.format.parts.some((part) => part.itemType === "multiple-choice");
	/** Topics of a goal whose teaching chat has a correct check question. */
	const taughtSkills = (record: StudyGoalsRecord, goalId: string) => new Set(record.activities
		.filter((a) => a.goalId === goalId && a.type === "teach" && a.chatId)
		.filter((a) => teachCheckPassed((deps.chats.getChat(a.chatId!)?.messages ?? []) as LhMessage[]))
		.map((a) => a.skillId));
	const eligibleIds = (record: StudyGoalsRecord, ids: readonly string[]) =>
		ids.every((id) => isEligibleStudySource(record.sources.find((source) => source.id === id)));
	const needsConfirmation = (record: StudyGoalsRecord, goal: StudyGoal) =>
		goal.scopeNeedsConfirmation || !eligibleIds(record, goal.sourceIds);
	const requireConfirmedScope = (record: StudyGoalsRecord, goal: StudyGoal) => {
		if (needsConfirmation(record, goal)) throw new StudyGoalsError("Re-confirm the exam plan from eligible sources first.", 409);
	};

	const rehearsalSources = (record: StudyGoalsRecord, goal: StudyGoal) => record.sources
		.filter((source) => goal.sourceIds.includes(source.id) && isEligibleStudySource(source))
		.flatMap((source) => {
			const text = store.readSourceText(source.id);
			return text?.trim() ? [{ id: source.id, name: source.name, text }] : [];
		});
	const suitableRehearsal = (record: StudyGoalsRecord, goal: StudyGoal, rehearsal: StoredRehearsal) => {
		const current = record.goals.find((row) => row.id === goal.id);
		return !!current && !needsConfirmation(record, current) && current.confirmedAt === goal.confirmedAt
			&& rehearsal.confirmedAt === current.confirmedAt && eligibleIds(record, rehearsal.sourceIds)
			&& rehearsal.sourceIds.every((id) => current.sourceIds.includes(id));
	};
	const masteryExams = (goalId: string) => store.readMastery(goalId)?.exams ?? [];
	/** Topics under the bar in any failed Mastery Exam. */
	const examMisses = (goalId: string): ExamMiss[] => masteryExams(goalId).flatMap((exam) => {
		const outcome = exam.result?.mastery;
		if (!outcome || outcome.passed) return [];
		return outcome.topics.filter((topic) => topic.score < MASTERY.topicScore)
			.map((topic) => ({ skillId: topic.skillId, localDate: outcome.localDate, recordedAt: exam.result!.submittedAt }));
	});
	const passedExam = (goalId: string) => masteryExams(goalId).find((exam) => exam.result?.mastery?.passed)?.result;
	/** Every topic Verified. @param record must carry examMisses (schedulingRecord). */
	const isReady = (record: StudyGoalsRecord, evidence: readonly StudyEvidence[], goal: StudyGoal, now: number) => {
		const progress = goalProgress(record, evidence, goal, now);
		return goal.skills.length > 0 && progress.verified === goal.skills.length;
	};
	const masterySummary = (record: StudyGoalsRecord, evidence: readonly StudyEvidence[], goal: StudyGoal, now: number): MasterySummary => {
		const exams = masteryExams(goal.id);
		const passed = passedExam(goal.id);
		const last = exams.findLast((exam) => exam.result?.mastery)?.result;
		const running = exams.at(-1);
		const inProgress = !!running && !running.result && suitableRehearsal(record, goal, running);
		const slots = masterySlots(goal);
		return {
			unlocked: !passed && isReady(record, evidence, goal, now),
			inProgress,
			questions: inProgress ? running.items.length : slots.length,
			minutes: Math.round((inProgress ? examSeconds(running) : masterySeconds(goal, slots)) / 60),
			...(passed ? { mastered: { localDate: passed.mastery!.localDate, score: passed.score } } : {}),
			...(last ? { last: { passed: last.mastery!.passed, score: last.score, topics: last.mastery!.topics, beforeReady: last.mastery!.beforeReady } } : {}),
		};
	};
	const achievements = (record: StudyGoalsRecord, evidence: readonly StudyEvidence[], goal: StudyGoal, now: number) => {
		const own = evidence.filter((row) => row.goalId === goal.id);
		const passed = passedExam(goal.id)?.mastery;
		const medals: Record<string, TopicMedal> = {};
		const badges: string[] = [];
		for (const progress of goalProgress(record, evidence, goal, now).skills) {
			const rows = own.filter((row) => row.skillId === progress.skillId);
			const inExam = !!passed?.topics.some((topic) => topic.skillId === progress.skillId && topic.score >= MASTERY.topicScore);
			const medal = topicMedal(rows, progress.status, inExam);
			if (medal) medals[progress.skillId] = medal;
			if (problemBadge(rows)) badges.push(progress.skillId);
		}
		return { medals, badges };
	};
	const streak = (record: StudyGoalsRecord, now: number, tz: string) => studyStreak({
		activities: record.activities, examTime: store.readExamTime(), budgetMinutes: record.settings.dailyMinutes,
		now, tz, dayStartHour: record.settings.dayStartHour,
	});
	/** A submitted exam's minutes count toward the streak. */
	const logExamTime = (exam: StoredRehearsal, now: number, tz: string) => {
		if (!exam.startedAt) return;
		const seconds = Math.min(examSeconds(exam), Math.max(0, (now - Date.parse(exam.startedAt)) / 1000));
		store.addExamTime({ id: exam.id, localDate: logicalDate(now, tz, store.read().settings.dayStartHour), minutes: Math.round(seconds / 60) });
	};
	/** Everything this goal has already asked: practice chats, practice exams, Mastery Exams. */
	const pastQuestions = (record: StudyGoalsRecord, evidence: readonly StudyEvidence[], goalId: string) => {
		const asked = record.activities.filter((a) => a.goalId === goalId && a.chatId)
			.flatMap((a) => practiceStatements((deps.chats.getChat(a.chatId!)?.messages ?? []) as LhMessage[]));
		const mastery = store.readMastery(goalId);
		const questions = [...asked, ...(mastery?.seen ?? []), ...(store.readRehearsal(goalId)?.items ?? []).map((item) => item.question),
			...(mastery?.exams ?? []).flatMap((exam) => exam.items.map((item) => item.question))];
		const fingerprints = new Set([
			...questions.map((question) => problemFingerprint(question)),
			...evidence.filter((row) => row.goalId === goalId).map((row) => row.fingerprint),
		].filter((print): print is string => !!print));
		return { questions, fingerprints };
	};

	// ─── Imported practice exams (*.exam.json) ─────────────────────────────
	const practiceOf = (goalId: string) => store.readPracticeExams(goalId) ?? { goalId, exams: [] };
	const latestPracticeAttempt = (goalId: string): PracticeAttempt | undefined => practiceOf(goalId).exams
		.flatMap((entry) => entry.attempts).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
	const findPractice = (goalId: string, examId: string) => {
		const file = practiceOf(goalId);
		const entry = file.exams.find((e) => e.exam.id === examId);
		if (!entry) throw new StudyGoalsError("Unknown practice exam.", 404);
		return { file, entry };
	};
	const normGoal = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	const matchGoal = (record: StudyGoalsRecord, match: string): StudyGoal => {
		const wanted = normGoal(match);
		let hits = record.goals.filter((g) => g.course && normGoal(g.course) === wanted);
		if (hits.length === 0) hits = record.goals.filter((g) => normGoal(g.title).includes(wanted));
		if (hits.length > 1) hits = hits.filter((g) => g.status === "active");
		if (hits.length === 0) throw new StudyGoalsError(`No Study Goal matches "${match}". Add that exam first, then import the practice exam.`, 404);
		if (hits.length > 1) throw new StudyGoalsError(`Several Study Goals match "${match}". Pause the ones you are not using and import again.`, 409);
		return hits[0]!;
	};
	const practiceSummary = (entry: StoredPracticeExam): PracticeExamSummary => ({
		id: entry.exam.id, title: entry.exam.title, totalPoints: entry.exam.totalPoints, items: entry.exam.items.length,
		...(entry.exam.timeLimitMinutes ? { timeLimitMinutes: entry.exam.timeLimitMinutes } : {}),
		inProgress: !!entry.draft,
		attempts: entry.attempts.map((a) => ({ id: a.id, submittedAt: a.submittedAt, earned: a.grade.earned, total: a.grade.total })),
	});
	const cleanAnswers = (exam: StoredPracticeExam["exam"], raw: unknown): PracticeAnswers => {
		const out: PracticeAnswers = {};
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
		const known = new Set(exam.items.map((i) => i.id));
		for (const [id, value] of Object.entries(raw)) {
			if (!known.has(id)) continue;
			if (typeof value === "string" && value.length <= 500) out[id] = value;
			else if (typeof value === "boolean") out[id] = value;
			else if (Array.isArray(value) && value.length <= 26 && value.every((v) => typeof v === "string" && v.length <= 20)) out[id] = value as string[];
		}
		return out;
	};
	const cleanFlags = (exam: StoredPracticeExam["exam"], raw: unknown): string[] => {
		const known = new Set(exam.items.map((i) => i.id));
		return Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === "string" && known.has(id)))] : [];
	};
	const practiceView = (goalId: string, entry: StoredPracticeExam, now: number) => {
		const goal = store.read().goals.find((g) => g.id === goalId);
		return {
			goal: { id: goalId, title: goal?.title ?? "", skills: (goal?.skills ?? []).map((s) => ({ id: s.id, name: s.name })) },
			exam: publicExam(entry.exam),
			...(entry.draft ? { draft: entry.draft, elapsedSeconds: Math.max(0, Math.round((now - Date.parse(entry.draft.startedAt)) / 1000)) } : {}),
			attempts: entry.attempts,
		};
	};

	/** Skills under the pass line in the goal's latest practice-exam attempt and not yet cleanly solved since, weakest first. */
	const examWeakFor = (goalId: string, evidence: readonly StudyEvidence[]): string[] => {
		const practice = latestPracticeAttempt(goalId);
		if (!practice) return [];
		const solved = new Set(evidence.filter((row) => row.goalId === goalId && row.recordedAt > practice.submittedAt && isCleanSolve(row)).map((row) => row.skillId));
		return weakSkills(practice.grade).filter((id) => !solved.has(id));
	};

	const schedulingRecord = (record: StudyGoalsRecord, evidence: readonly StudyEvidence[]) => ({
		...record,
		examMisses: Object.fromEntries(record.goals.map((goal) => [goal.id, examMisses(goal.id)])),
		goals: record.goals.map((goal) => needsConfirmation(record, goal) ? { ...goal, scopeNeedsConfirmation: true } : goal),
		examWeak: Object.fromEntries(record.goals.map((goal) => [goal.id, examWeakFor(goal.id, evidence)])),
		rehearsalMisses: Object.fromEntries(record.goals.map((goal) => {
			const summary = rehearsalSummary(store.readRehearsal(goal.id));
			const resolved = new Set(evidence.filter((row) => row.goalId === goal.id && row.recordedAt > (summary?.submittedAt ?? "") && isCleanSolve(row)).map((row) => row.skillId));
			// Weak skills of an imported practice exam also raise priority, like a rehearsal miss.
			return [goal.id, [...new Set([...(summary?.missedSkillIds.filter((id) => !resolved.has(id)) ?? []), ...examWeakFor(goal.id, evidence)])]];
		})),
	});

	/** A launch writes its activity ("launching", no chatId) before it creates the chat. If the process
	 *  died in between the chat's id was never recorded; adopt the empty chat it created (same title and
	 *  kind, created at or after launchedAt, not linked to anything else). Idempotent; one list read
	 *  only while such an activity exists. */
	function adoptOrphanChats(): void {
		const pending = store.read().activities.filter((a) => a.status === "launching" && !a.chatId);
		if (!pending.length) return;
		const record = store.read();
		const linked = new Set([...record.activities.map((a) => a.chatId), ...record.historical.map((h) => h.chatId)]);
		const chats = deps.chats.listChats();
		const adopted = new Map<string, string>();
		for (const activity of pending) {
			const goal = record.goals.find((g) => g.id === activity.goalId);
			const skill = goal?.skills.find((s) => s.id === activity.skillId);
			if (!goal || !skill) continue;
			const title = activityTitle(goal, skill, activity.type);
			const kind: ChatKind = activity.type === "practice" ? "practice" : "teach";
			const match = chats
				.filter((c) => c.title === title && c.kind === kind && c.messageCount === 0 && !linked.has(c.id) && c.createdAt >= activity.launchedAt)
				.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
			if (!match) continue;
			linked.add(match.id);
			adopted.set(activity.id, match.id);
		}
		if (!adopted.size) return;
		store.update((r) => {
			r.activities = r.activities.map((a) => (adopted.has(a.id) && !a.chatId ? { ...a, chatId: adopted.get(a.id)!, status: "open" as const } : a));
		});
		for (const chatId of adopted.values()) {
			try { deps.chats.stampSettings(chatId); } catch { /* the birth stamp is best effort on adoption */ }
		}
	}

	const service = {
		adoptOrphanChats,

		async importFiles(files: readonly IntakeFile[], now = serverNow()): Promise<IntakeResult> {
			const sources: StudySource[] = [];
			const refused: IntakeResult["refused"] = [];
			const duplicates: string[] = [];
			const seen = new Set<string>();
			for (const file of files) {
				// Hash and measure before conversion touches the bytes.
				const id = sha256(file.bytes);
				const byteLength = file.bytes.byteLength;
				if (seen.has(id)) {
					duplicates.push(file.name);
					continue;
				}
				const read = await readIntakeText(file.name, file.bytes);
				if ("error" in read) {
					refused.push({ name: file.name, error: read.error });
					continue;
				}
				seen.add(id);
				sources.push(upsertSource({
					id, name: file.name, kind: read.kind, bytes: byteLength,
					importedAt: new Date(now).toISOString(), textChars: read.text.length,
					...(isSuspiciousStudySourceName(file.name) ? { excluded: true } : {}),
				}, read.text));
			}
			return { sources, refused, duplicates };
		},

		/** Reads a Canvas Study exam folder (exam-manifest.json + EXAM_BRIEF.md + scoped files). */
		async importCanvas(folder: string, tz?: string, now = serverNow()): Promise<IntakeResult> {
			let dir: string;
			try {
				dir = deps.resolveLearnerPath(folder);
			} catch (err) {
				throw new StudyGoalsError(err instanceof Error ? err.message : "That folder is not readable.", 403);
			}
			const manifestPath = path.join(dir, "exam-manifest.json");
			let raw: unknown;
			try {
				raw = JSON.parse(fs.readFileSync(deps.resolveLearnerPath(manifestPath), "utf-8"));
			} catch {
				throw new StudyGoalsError("No readable exam-manifest.json in that folder.", 400);
			}
			const manifest = parseCanvasManifest(raw);
			if ("error" in manifest) throw new StudyGoalsError(manifest.error, 400);
			const canvas = { examSlug: manifest.exam.slug, courseCode: manifest.course.courseCode, manifestPath };
			const at = new Date(now).toISOString();
			const sources: StudySource[] = [];
			const refused: IntakeResult["refused"] = [];
			const duplicates: string[] = [];
			const seen = new Set<string>();
			let skippedAnswerKeys = manifest.skippedAnswerKeys;
			// The manifest's own facts are a source too, so the proposer can cite them.
			const header = [
				`Canvas exam: ${manifest.exam.title}`,
				manifest.course.name ? `Course: ${manifest.course.name}${manifest.course.courseCode ? ` (${manifest.course.courseCode})` : ""}` : "",
				...dueLines(manifest.exam.dueAt, tz),
				manifest.exam.pointsPossible !== null ? `Points possible (Canvas): ${manifest.exam.pointsPossible}` : "",
			].filter(Boolean).join("\n");
			let brief = "";
			try {
				brief = fs.readFileSync(deps.resolveLearnerPath(path.join(dir, "EXAM_BRIEF.md")), "utf-8");
			} catch {
				refused.push({ name: "EXAM_BRIEF.md", error: "Missing or unreadable." });
			}
			const briefText = `${header}\n\n${brief}`.trim();
			seen.add(sha256(briefText));
			sources.push(upsertSource({
				id: sha256(briefText), name: "EXAM_BRIEF.md", kind: "canvas-brief", bytes: Buffer.byteLength(briefText),
				importedAt: at, textChars: briefText.length, canvas,
			}, briefText));
			for (const entry of manifest.entries) {
				let bytes: Uint8Array;
				try {
					const resolved = deps.resolveLearnerPath(entry.path);
					// The recorded path was checked by the manifest parser; a symlink
					// can still lead into an answer-key folder, so check the real path too.
					if (isAnswerKeyPath(fs.realpathSync(resolved))) {
						skippedAnswerKeys++;
						continue;
					}
					bytes = fs.readFileSync(resolved);
				} catch {
					refused.push({ name: entry.name, error: "Not readable (file access or missing)." });
					continue;
				}
				// Hash and measure before conversion touches the bytes.
				const id = sha256(bytes);
				const byteLength = bytes.byteLength;
				if (seen.has(id)) {
					duplicates.push(entry.name);
					continue;
				}
				const read = await readIntakeText(path.basename(entry.path), bytes);
				if ("error" in read) {
					refused.push({ name: entry.name, error: read.error });
					continue;
				}
				seen.add(id);
				sources.push(upsertSource({
					id, name: entry.name, kind: "canvas-file", bytes: byteLength,
					importedAt: at, textChars: read.text.length, canvas,
				}, read.text));
			}
			return { sources, refused, duplicates, canvas: { exam: manifest.exam, course: manifest.course, skippedAnswerKeys } };
		},

		async startRehearsal(goalId: string, withProblems: boolean, signal?: AbortSignal): Promise<RehearsalView> {
			// The countdown starts when the questions are first handed over.
			const view = (stored: StoredRehearsal) => {
				const now = serverNow();
				const timed = stored.startedAt ? stored : { ...stored, startedAt: new Date(now).toISOString() };
				if (timed !== stored) store.writeRehearsal(timed);
				return rehearsalView(timed, now);
			};
			const record = store.read();
			const goal = record.goals.find((candidate) => candidate.id === goalId);
			if (!goal) throw new StudyGoalsError("Unknown goal.", 404);
			requireConfirmedScope(record, goal);
			const existing = store.readRehearsal(goalId);
			if (existing && !existing.result && existing.publicTextChecked && suitableRehearsal(record, goal, existing)) return view(existing);
			if (!supportsRehearsal(goal)) throw new StudyGoalsError("Confirm a multiple-choice exam part first.", 400);
			if (withProblems && !goal.format.parts.some((part) => part.itemType === "problem" && part.itemCount === 3)) {
				throw new StudyGoalsError("Confirm a three-problem exam part first.", 400);
			}
			const running = rehearsalStarts.get(goalId);
			if (running) return view(await running);
			const sources = rehearsalSources(record, goal);
			if (!sources.length) throw new StudyGoalsError("Include study material before starting a rehearsal.", 400);
			const creation = (async () => {
				const generated = await generateRehearsal(await getEngine(), goal, sources, withProblems, signal);
				if (!suitableRehearsal(store.read(), goal, generated)) {
					throw new StudyGoalsError("Source selection changed. Start the rehearsal again.", 409);
				}
				generated.previous = rehearsalSummary(existing);
				if (existing) {
					const mastery: StoredMastery = store.readMastery(goalId) ?? { goalId, exams: [] };
					store.writeMastery({ ...mastery, seen: [...(mastery.seen ?? []), ...existing.items.map((item) => item.question)] });
				}
				store.writeRehearsal(generated);
				return generated;
			})();
			rehearsalStarts.set(goalId, creation);
			try { return view(await creation); } finally { rehearsalStarts.delete(goalId); }
		},

		async submitRehearsal(goalId: string, id: string, raw: unknown, now: number, signal?: AbortSignal, tz?: string): Promise<RehearsalView> {
			const record = store.readRehearsal(goalId);
			if (!record || record.id !== id) throw new StudyGoalsError("Unknown rehearsal.", 404);
			if (record.result) return rehearsalView(record, now);
			const state = store.read();
			const goal = state.goals.find((row) => row.id === goalId);
			if (!goal || !record.publicTextChecked || !suitableRehearsal(state, goal, record)) {
				throw new StudyGoalsError("This rehearsal is no longer available. Start a new rehearsal from eligible sources.", 409);
			}
			const answers = completeRehearsalAnswers(record, raw, rehearsalExpired(record, now));
			if (!answers) throw new StudyGoalsError("Answer every question before submitting.", 400);
			const running = rehearsalSubmits.get(id);
			if (running) return rehearsalView(await running, now);
			const submission = (async () => {
				const result = await gradeRehearsal(record, answers, now, getEngine, signal);
				if (store.readRehearsal(goalId)?.id !== id || !suitableRehearsal(store.read(), goal, record)) throw new StudyGoalsError("This rehearsal was released.", 409);
				const graded = { ...record, result };
				store.writeRehearsal(graded);
				logExamTime(record, now, tz && isValidTimeZone(tz) ? tz : goalTimeZone(goal));
				return graded;
			})();
			rehearsalSubmits.set(id, submission);
			try { return rehearsalView(await submission, now); } finally { rehearsalSubmits.delete(id); }
		},

		/** Starts or resumes the Mastery Exam. @param anyway start before Ready. */
		async startMastery(goalId: string, anyway: boolean, tz: string, signal?: AbortSignal): Promise<RehearsalView> {
			requireTz(tz);
			// The countdown starts when the questions are first handed over.
			const view = (exam: StoredRehearsal) => {
				const now = serverNow();
				if (exam.startedAt) return rehearsalView(exam, now);
				const timed = { ...exam, startedAt: new Date(now).toISOString() };
				const mastery = store.readMastery(goalId)!;
				store.writeMastery({ ...mastery, exams: mastery.exams.map((row) => row.id === timed.id ? timed : row) });
				return rehearsalView(timed, now);
			};
			service.reconcileAll();
			const record = store.read();
			const goal = record.goals.find((candidate) => candidate.id === goalId);
			if (!goal) throw new StudyGoalsError("Unknown goal.", 404);
			requireConfirmedScope(record, goal);
			const existing = masteryExams(goalId).at(-1);
			if (existing && !existing.result && suitableRehearsal(record, goal, existing)) return view(existing);
			if (passedExam(goalId)) throw new StudyGoalsError("This exam is already mastered.", 409);
			const now = serverNow();
			const evidence = store.readEvidence();
			const scheduled = schedulingRecord(record, evidence);
			if (goalProgress(scheduled, evidence, goal, now).past) throw new StudyGoalsError("This exam date has passed.", 409);
			const ready = isReady(scheduled, evidence, goal, now);
			if (!ready && !anyway) throw new StudyGoalsError("The Mastery Exam unlocks when every topic is Verified.", 409);
			const key = `mastery:${goalId}`;
			const running = rehearsalStarts.get(key);
			if (running) return view(await running);
			const sources = rehearsalSources(record, goal);
			if (!sources.length) throw new StudyGoalsError("Include study material before starting the Mastery Exam.", 400);
			const creation = (async () => {
				const generated = await generateMastery(await getEngine(), goal, sources, pastQuestions(record, evidence, goalId), !ready, signal);
				if (!suitableRehearsal(store.read(), goal, generated)) {
					throw new StudyGoalsError("Source selection changed. Start the Mastery Exam again.", 409);
				}
				const mastery: StoredMastery = store.readMastery(goalId) ?? { goalId, exams: [] };
				// An unsubmitted exam from an older scope is dropped, but its questions stay seen.
				const dropped = mastery.exams.filter((exam) => !exam.result).flatMap((exam) => exam.items.map((item) => item.question));
				store.writeMastery({ ...mastery, seen: [...(mastery.seen ?? []), ...dropped], exams: [...mastery.exams.filter((exam) => exam.result), generated] });
				return generated;
			})();
			rehearsalStarts.set(key, creation);
			try { return view(await creation); } finally { rehearsalStarts.delete(key); }
		},

		async submitMastery(goalId: string, id: string, raw: unknown, now: number, tz: string, signal?: AbortSignal): Promise<RehearsalView> {
			requireTz(tz);
			const record = masteryExams(goalId).find((exam) => exam.id === id);
			if (!record) throw new StudyGoalsError("Unknown Mastery Exam.", 404);
			if (record.result) return rehearsalView(record, now);
			const state = store.read();
			const goal = state.goals.find((row) => row.id === goalId);
			if (!goal || !suitableRehearsal(state, goal, record)) {
				throw new StudyGoalsError("This Mastery Exam is no longer available. Start a new one.", 409);
			}
			const answers = completeRehearsalAnswers(record, raw, rehearsalExpired(record, now));
			if (!answers) throw new StudyGoalsError("Answer every question before submitting.", 400);
			const running = rehearsalSubmits.get(id);
			if (running) return rehearsalView(await running, now);
			const submission = (async () => {
				const localDate = logicalDate(now, tz, state.settings.dayStartHour);
				const result = await gradeMastery(record, answers, now, localDate, getEngine, signal);
				const mastery = store.readMastery(goalId);
				if (!mastery?.exams.some((exam) => exam.id === id) || !suitableRehearsal(store.read(), goal, record)) throw new StudyGoalsError("This Mastery Exam was released.", 409);
				const graded = { ...record, result };
				store.writeMastery({ ...mastery, exams: mastery.exams.map((exam) => exam.id === id ? graded : exam) });
				logExamTime(record, now, tz);
				return graded;
			})();
			rehearsalSubmits.set(id, submission);
			try { return rehearsalView(await submission, now); } finally { rehearsalSubmits.delete(id); }
		},

		/** The latest submitted Mastery Exam, for its results screen. */
		/** Imports one `*.exam.json` onto the Study Goal whose course matches its goalMatch. Same exam id = replace the exam, keep attempts. */
		importPracticeExam(input: unknown, now: number): { goalId: string; goalTitle: string; replaced: boolean; exam: PracticeExamSummary } {
			let raw = input;
			if (typeof input === "string") {
				try { raw = JSON.parse(input.replace(/^﻿/, "")); } catch { throw new StudyGoalsError("This file is not valid JSON.", 400); }
			}
			const parsed = parsePracticeExam(raw);
			if (parsed.errors) throw new StudyGoalsError(`Can't import this exam: ${parsed.errors.slice(0, 5).join(" ")}${parsed.errors.length > 5 ? ` (+${parsed.errors.length - 5} more)` : ""}`, 400);
			const { exam } = parsed;
			const goal = matchGoal(store.read(), exam.goalMatch);
			const skillIds = new Set(goal.skills.map((s) => s.id));
			const unknown = [...new Set(exam.items.map((i) => i.skill).filter((id) => !skillIds.has(id)))];
			if (unknown.length) throw new StudyGoalsError(`These skills are not on "${goal.title}": ${unknown.join(", ")}. Its skills are ${[...skillIds].join(", ")}.`, 400);
			const file = practiceOf(goal.id);
			const existing = file.exams.find((e) => e.exam.id === exam.id);
			if (existing) {
				existing.exam = exam;
				if (existing.draft) existing.draft = { ...existing.draft, answers: cleanAnswers(exam, existing.draft.answers), flagged: cleanFlags(exam, existing.draft.flagged), at: Math.min(existing.draft.at, exam.items.length - 1) };
			} else {
				file.exams.push({ exam, importedAt: new Date(now).toISOString(), attempts: [] });
			}
			store.writePracticeExams(file);
			return { goalId: goal.id, goalTitle: goal.title, replaced: !!existing, exam: practiceSummary(file.exams.find((e) => e.exam.id === exam.id)!) };
		},

		/** The exam as the learner sees it (no answers), the saved draft and every graded attempt. Starts the clock when asked. */
		practiceExam(goalId: string, examId: string, now: number, start = false) {
			const { file, entry } = findPractice(goalId, examId);
			if (start && !entry.draft) {
				const stamp = new Date(now).toISOString();
				entry.draft = { answers: {}, flagged: [], at: 0, startedAt: stamp, updatedAt: stamp };
				store.writePracticeExams(file);
			}
			return practiceView(goalId, entry, now);
		},

		/** Saves answers as the learner goes (and starts the clock if it had not started). */
		savePracticeDraft(goalId: string, examId: string, raw: unknown, now: number): { savedAt: string } {
			const { file, entry } = findPractice(goalId, examId);
			const body = (typeof raw === "object" && raw !== null ? raw : {}) as { answers?: unknown; flagged?: unknown; at?: unknown };
			const at = typeof body.at === "number" && Number.isInteger(body.at) ? Math.min(Math.max(0, body.at), entry.exam.items.length - 1) : entry.draft?.at ?? 0;
			const savedAt = new Date(now).toISOString();
			entry.draft = {
				answers: cleanAnswers(entry.exam, body.answers), flagged: cleanFlags(entry.exam, body.flagged), at,
				startedAt: entry.draft?.startedAt ?? savedAt, updatedAt: savedAt,
			};
			store.writePracticeExams(file);
			return { savedAt };
		},

		/** Abandons the attempt in progress (nothing is graded or recorded). */
		discardPracticeDraft(goalId: string, examId: string): void {
			const { file, entry } = findPractice(goalId, examId);
			delete entry.draft;
			store.writePracticeExams(file);
		},

		/** Grades the attempt, stores it, and writes one evidence row per tested skill through the ordinary evidence path. */
		submitPracticeExam(goalId: string, examId: string, raw: unknown, now: number, tz: string) {
			requireTz(tz);
			const { file, entry } = findPractice(goalId, examId);
			const body = (typeof raw === "object" && raw !== null ? raw : {}) as { answers?: unknown; flagged?: unknown };
			if (!entry.draft && body.answers === undefined) throw new StudyGoalsError("Start the exam first.", 400);
			const answers: PracticeAnswers = { ...(entry.draft?.answers ?? {}), ...cleanAnswers(entry.exam, body.answers) };
			const flagged = body.flagged === undefined ? entry.draft?.flagged ?? [] : cleanFlags(entry.exam, body.flagged);
			const record = store.read();
			if (!record.goals.some((g) => g.id === goalId)) throw new StudyGoalsError("Unknown goal.", 404);
			const startedAt = entry.draft?.startedAt ?? new Date(now).toISOString();
			const grade = gradeExam(entry.exam, answers);
			const attemptId = `${examId}:${now}`;
			const localDate = logicalDate(now, tz, record.settings.dayStartHour);
			const seconds = Math.max(0, Math.round((now - Date.parse(startedAt)) / 1000));
			const attempt: PracticeAttempt = {
				id: attemptId, startedAt, submittedAt: new Date(now).toISOString(), localDate, tz, seconds, grade, flagged,
				effects: grade.skills.map((s) => ({ skillId: s.skillId, outcome: skillOutcome(s) })),
			};
			// Evidence first (idempotent by attemptId); a crash before the attempt is saved leaves the draft to resubmit.
			store.appendEvidence(skillEvidence({ examId, attemptId, goalId, grade, submittedAt: now, tz, dayStartHour: record.settings.dayStartHour }));
			const cap = (entry.exam.timeLimitMinutes ?? 120) * 60;
			store.addExamTime({ id: `practice:${attemptId}`, localDate, minutes: Math.round(Math.min(seconds, cap) / 60) });
			entry.attempts.push(attempt);
			delete entry.draft;
			store.writePracticeExams(file);
			return { attempt, ...practiceView(goalId, entry, now) };
		},

		reviewMastery(goalId: string): RehearsalView | null {
			const exam = masteryExams(goalId).findLast((row) => row.result);
			return exam ? rehearsalView(exam, serverNow()) : null;
		},

		setSourceExcluded(id: string, excluded: boolean): StudySource {
			const record = store.update((r) => {
				const source = r.sources.find((s) => s.id === id);
				if (!source) throw new StudyGoalsError("Unknown source.", 404);
				if (!excluded && isStudyAnswerKeyName(source.name)) {
					throw new StudyGoalsError("Answer-key filenames are blocked. Rename the study file and re-import it.", 400);
				}
				source.excluded = excluded;
				if (excluded) {
					for (const goal of r.goals) {
						if (goal.sourceIds.includes(id)) goal.scopeNeedsConfirmation = true;
					}
				}
			});
			return record.sources.find((s) => s.id === id)!;
		},

		/** Cached by source bytes + parser/schema version: a repeat costs no model call. */
		async propose(sourceIds: readonly string[], signal?: AbortSignal): Promise<{ record: ProposalRecord; cached: boolean }> {
			let ids = [...new Set(sourceIds)];
			if (ids.length === 0) throw new StudyGoalsError("Import at least one source first.", 400);
			const record = store.read();
			const requested = ids.map((id) => record.sources.find((s) => s.id === id));
			if (requested.some((s) => !s)) throw new StudyGoalsError("Unknown source.", 404);
			const known = requested.filter(isEligibleStudySource);
			ids = known.map((s) => s.id);
			if (!ids.length) throw new StudyGoalsError("Include at least one source first.", 400);
			const key = proposalKeyFor(ids);
			const cached = service.readProposal(key);
			if (cached) return { record: cached, cached: true };
			const engine = await deps.proposerEngine();
			if ("refused" in engine) throw engine.refused;
			const inputs: ProposerSource[] = known.map((s) => ({ id: s.id, name: s.name, text: store.readSourceText(s.id) ?? "" }));
			const deadline = new AbortController();
			const timer = setTimeout(() => deadline.abort(), deps.proposerTimeoutMs ?? PROPOSER_TIMEOUT_MS);
			let result: Awaited<ReturnType<typeof proposeExamScope>>;
			try {
				result = await proposeExamScope({ engine, sources: inputs, signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal, onUsage: deps.onUsage });
			} catch (err) {
				if (deadline.signal.aborted && !signal?.aborted) throw new StudyGoalsError(FAILURE_MESSAGES.timeout, FAILURE_STATUS.timeout, "provider_timeout");
				throw asLearnerFailure(err);
			} finally {
				clearTimeout(timer);
			}
			const { raw, model } = result;
			if (!eligibleIds(store.read(), ids)) {
				throw new StudyGoalsError("Source selection changed. Propose the exam plan again.", 409);
			}
			const saved: ProposalRecord = { key, sourceIds: ids.sort(), createdAt: new Date().toISOString(), model, proposal: sanitizeProposal(raw, ids) };
			store.writeProposal(saved);
			return { record: saved, cached: false };
		},

		readProposal(key: string): ProposalRecord | null {
			const proposal = store.readProposal(key);
			return proposal && eligibleIds(store.read(), proposal.sourceIds) ? proposal : null;
		},

		/** Confirms a proposal into a goal. A second confirm of the same proposal returns the existing goal. */
		confirm(body: unknown, now = serverNow()): { goal: StudyGoal; duplicate: boolean } {
			const key = (body as { proposalKey?: unknown } | null)?.proposalKey;
			const proposal = typeof key === "string" ? service.readProposal(key) : null;
			if (!proposal) throw new StudyGoalsError("Unknown proposal.", 404);
			const parsed = parseConfirmation(body, proposal.sourceIds);
			if ("error" in parsed) throw new StudyGoalsError(parsed.error, 400);
			let result: { goal: StudyGoal; duplicate: boolean } | undefined;
			store.update((r) => {
				const existing = r.goals.find((g) => g.proposalKey === parsed.proposalKey);
				if (existing) {
					result = { goal: existing, duplicate: true };
					return;
				}
				const at = new Date(now).toISOString();
				const goal: StudyGoal = {
					id: newGoalId(), title: parsed.title, ...(parsed.course ? { course: parsed.course } : {}), status: "active",
					deadline: parsed.deadline, ...((parsed.tz ?? parsed.deadline?.tz) ? { tz: parsed.tz ?? parsed.deadline!.tz } : {}), format: parsed.format,
					...(parsed.mastery ? { mastery: parsed.mastery } : {}),
					skills: parsed.skills.map((s, i) => ({ ...s, id: `s${i + 1}`, order: i })),
					sourceIds: proposal.sourceIds, proposalKey: parsed.proposalKey, mockTarget: r.settings.mockTarget,
					createdAt: at, confirmedAt: at,
				};
				r.goals.push(goal);
				result = { goal, duplicate: false };
			});
			return result!;
		},

		/** Edits a confirmed goal (date, scope, weights). Kept skill ids stay stable. */
		updateGoal(goalId: string, body: unknown, now = serverNow()): StudyGoal {
			let updated: StudyGoal | undefined;
			store.update((r) => {
				const goal = r.goals.find((g) => g.id === goalId);
				if (!goal) throw new StudyGoalsError("Unknown goal.", 404);
				const key = (body as { proposalKey?: unknown } | null)?.proposalKey;
				const replacement = typeof key === "string" ? store.readProposal(key) : null;
				const blocked = needsConfirmation(r, goal);
				if (blocked && (!replacement || !eligibleIds(r, replacement.sourceIds) || !replacement.sourceIds.every((id) => goal.sourceIds.includes(id)))) {
					throw new StudyGoalsError("Use a new proposal from this goal's eligible sources to re-confirm.", 409);
				}
				const sourceIds = blocked ? replacement!.sourceIds : goal.sourceIds;
				const parsed = parseConfirmation({ ...(body as object), proposalKey: blocked ? replacement!.key : goal.proposalKey }, sourceIds);
				if ("error" in parsed) throw new StudyGoalsError(parsed.error, 400);
				const used = new Set(goal.skills.map((s) => s.id));
				let next = goal.skills.length + 1;
				goal.title = parsed.title;
				if (parsed.course) goal.course = parsed.course; else delete goal.course;
				goal.deadline = parsed.deadline;
				if (parsed.tz) goal.tz = parsed.tz;
				goal.format = parsed.format;
				if (parsed.mastery) goal.mastery = parsed.mastery;
				goal.skills = parsed.skills.map((s, i) => {
					let id = s.id && used.has(s.id) ? s.id : undefined;
					if (!id) { while (used.has(`s${next}`)) next++; id = `s${next}`; used.add(id); }
					return { ...s, id, order: i };
				});
				goal.confirmedAt = new Date(now).toISOString();
				if (blocked) {
					goal.sourceIds = sourceIds;
					goal.proposalKey = parsed.proposalKey;
					delete goal.scopeNeedsConfirmation;
				}
				updated = goal;
			});
			return updated!;
		},

		setGoalStatus(goalId: string, status: "active" | "paused"): StudyGoal {
			let updated: StudyGoal | undefined;
			store.update((r) => {
				const goal = r.goals.find((g) => g.id === goalId);
				if (!goal) throw new StudyGoalsError("Unknown goal.", 404);
				goal.status = status;
				updated = goal;
			});
			return updated!;
		},

		updateSettings(patch: Partial<Pick<StudySettings, "dailyMinutes" | "blockMinutes">>): StudySettings {
			const r = store.update((rec) => {
				const ok = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
				if (patch.dailyMinutes !== undefined) {
					if (!ok(patch.dailyMinutes, 5, 600)) throw new StudyGoalsError("Daily minutes must be 5-600.", 400);
					rec.settings.dailyMinutes = patch.dailyMinutes;
				}
				if (patch.blockMinutes !== undefined) {
					if (!ok(patch.blockMinutes, 5, 10)) throw new StudyGoalsError("Blocks are 5-10 minutes.", 400);
					rec.settings.blockMinutes = patch.blockMinutes;
				}
			});
			return r.settings;
		},

		/** Idempotent: records evidence from one chat's practice attempts. */
		/** True when the chat belongs to a study block or a historical mapping (in-memory index). */
		isLinked(chatId: string): boolean {
			return store.linkedChatIds().has(chatId);
		},

		/** True only for a chat launched by a study block: the remote chat scope.
		 *  Historical mappings stay local. */
		isBlockChat(chatId: string): boolean {
			return store.read().activities.some((a) => a.chatId === chatId);
		},

		/** Idempotent: records evidence from one chat's practice attempts. Unlinked chats return early without disk reads. */
		reconcileChat(chatId: string): StudyEvidence[] {
			if (!store.linkedChatIds().has(chatId)) return [];
			const record = store.read();
			const evidence = chatEvidence(chatId, record);
			const activity = record.activities.find((a) => a.chatId === chatId);
			if (activity?.charged === false) {
				const messages = deps.chats.getChat(chatId)?.messages as LhMessage[] | undefined;
				const answered = activity.type === "practice"
					? messages?.some((m) => m.role === "custom" && (m.customType === "practice-thinking" || m.customType === "plugin-problem-submission"))
					: messages?.some((m) => m.role === "toolResult" && !m.isError && nativeInputCause(m, messages) === "learner")
						;
				if (answered || evidence.some((e) => e.outcome !== "dismissed")) {
					store.update((r) => {
						const current = r.activities.find((a) => a.chatId === chatId);
						if (current) current.charged = true;
					});
				}
			}
			const added = store.appendEvidence(evidence);
			captureFailures.delete(chatId);
			return added;
		},

		/** A settle-time capture failed: show the Today warning until a read saves it. */
		noteCaptureFailure(chatId: string): void {
			captureFailures.add(chatId);
		},

		reconcileAll(): StudyEvidence[] {
			adoptOrphanChats();
			const record = store.read();
			const ids = new Set([...record.activities.map((a) => a.chatId).filter((id): id is string => !!id), ...record.historical.map((h) => h.chatId)]);
			// One chat's failure must not hide the rest or fail the Today read: it is
			// remembered (a warning) and retried on the next read.
			return [...ids].flatMap((id) => {
				try {
					return service.reconcileChat(id);
				} catch (err) {
					captureFailures.add(id);
					console.error(`[study-goals] evidence capture failed for ${id}:`, err);
					return [];
				}
			});
		},

		today(now: number, tz: string): TodayView {
			requireTz(tz);
			service.reconcileAll();
			const record = store.read();
			const evidence = store.readEvidence();
			const scheduled = schedulingRecord(record, evidence);
			return {
				queue: buildToday(scheduled, evidence, now, tz),
				rehearsals: Object.fromEntries(record.goals.map((goal) => {
					const saved = store.readRehearsal(goal.id);
					return [goal.id, { available: supportsRehearsal(goal), inProgress: !!saved && !saved.result, score: rehearsalSummary(saved)?.score, questions: rehearsalQuestionCount(goal) }];
				})),
				goals: scheduled.goals,
				practiceExams: Object.fromEntries(scheduled.goals.map((g) => [g.id, practiceOf(g.id).exams.map(practiceSummary)])),
				progress: scheduled.goals.map((g) => goalProgress(scheduled, evidence, g, now)),
				mastery: Object.fromEntries(scheduled.goals.map((g) => [g.id, masterySummary(scheduled, evidence, g, now)])),
				achievements: Object.fromEntries(scheduled.goals.map((g) => [g.id, achievements(scheduled, evidence, g, now)])),
				streak: streak(record, now, tz),
				guides: Object.fromEntries(scheduled.goals.map((g) => [g.id, goalGuide(scheduled, evidence, g, now, tz, taughtSkills(record, g.id))])),
				settings: record.settings,
				sources: record.sources,
				warnings: captureFailures.size ? [EVIDENCE_CAPTURE_WARNING] : [],
				notices: deps.takeNotices?.() ?? [],
			};
		},

		/** The exam behind a study chat: progress, this topic's unlock state and
		 *  where to go after it. Null for other chats. */
		chatReadiness(chatId: string, now: number, tz: string) {
			requireTz(tz);
			service.reconcileChat(chatId);
			const record = store.read();
			const activity = record.activities.find((a) => a.chatId === chatId);
			const goal = record.goals.find((g) => g.id === activity?.goalId);
			if (!activity || !goal) return null;
			const evidence = store.readEvidence();
			const scheduled = schedulingRecord(record, evidence);
			const current = scheduled.goals.find((g) => g.id === goal.id)!;
			const taught = taughtSkills(record, goal.id);
			const { unlockLeft } = goalGuide(scheduled, evidence, current, now, tz, taught);
			return {
				goal, progress: goalProgress(scheduled, evidence, current, now), dayStartHour: record.settings.dayStartHour,
				streak: streak(record, now, tz),
				masteryReady: !passedExam(goal.id) && isReady(scheduled, evidence, current, now),
				topic: {
					skillId: activity.skillId, type: activity.type, unlockLeft: unlockLeft[activity.skillId] ?? 0,
					readyToPractice: taught.has(activity.skillId) || evidence.some((e) => e.goalId === goal.id && e.skillId === activity.skillId),
				},
				next: goalGuide(scheduled, evidence, current, now, tz, taught, activity.skillId).step,
			};
		},

		studyChat(chatId: string): boolean {
			try {
				return store.read().activities.some((a) => a.chatId === chatId);
			} catch {
				return false;
			}
		},

		leaveChat(chatId: string, next: boolean, now: number, tz: string, omitSourceReferences = false): LaunchResult | null {
			requireTz(tz);
			service.reconcileChat(chatId);
			const activity = store.read().activities.find((a) => a.chatId === chatId);
			if (!activity) return null;
			if (activity.charged === false) {
				store.update((r) => { r.activities = r.activities.filter((a) => a.chatId !== chatId); });
			}
			if (!next) return null;
			const evidence = store.readEvidence();
			const block = buildToday(schedulingRecord(store.read(), evidence), evidence, now, tz, activity).upcoming[0];
			return block ? service.launch({ ...block, omitSourceReferences }, now, tz, activity) : null;
		},

		/** Opens (or resumes) the one fixed-kind chat for a block. Topic choice:
		 *  any skill may be launched; only learner work charges the budget. */
		launch(input: { goalId: string; skillId: string; type?: ActivityType; omitSourceReferences?: boolean }, now: number, tz: string, omit?: Pick<StudyActivity, "goalId" | "skillId">): LaunchResult {
			requireTz(tz);
			adoptOrphanChats();
			const record = store.read();
			const goal = record.goals.find((g) => g.id === input.goalId);
			const skill = goal?.skills.find((s) => s.id === input.skillId);
			if (!goal || !skill) throw new StudyGoalsError("Unknown goal or skill.", 404);
			requireConfirmedScope(record, goal);
			const localDate = logicalDate(now, tz, record.settings.dayStartHour);
			const evidence = store.readEvidence();
			const teachDates = teachDatesFor(record, goal.id, skill.id);
			// Without an explicit type, resume today's block for this skill if one exists
			// (launching a teach block would otherwise flip the derived type to practice).
			const todays = record.activities.find((a) => a.goalId === goal.id && a.skillId === skill.id && a.localDate === localDate);
			const progress = skillProgress(skill.id, evidence.filter((row) => row.goalId === goal.id), teachDates, examMisses(goal.id).filter((miss) => miss.skillId === skill.id));
			const recheck = progress.status === "verified";
			const itemType = studySkillItemType(goal, skill);
			const queue = buildToday(schedulingRecord(record, evidence), evidence, now, tz, omit);
			const scheduled = queue.upcoming.find((block) => block.goalId === goal.id && block.skillId === skill.id);
			const type: ActivityType = recheck ? "practice"
				: input.type ?? (itemType === "multiple-choice" ? "practice"
					: todays?.type ?? scheduled?.type ?? (progress.status === "gap" ? "teach" : "practice"));
			const id = blockId(localDate, goal.id, skill.id, type);
			const sources = record.sources.filter((s) => goal.sourceIds.includes(s.id));
			const title = activityTitle(goal, skill, type);
			const existing = record.activities.find((a) => a.id === id);
			const resumed = existing?.chatId ? deps.chats.getChat(existing.chatId) : null;
			if (existing?.chatId && resumed) {
				return { activity: existing, chatId: existing.chatId, title, openingText: activityOpeningText(goal, skill, type, existing.minutes, sources, existing.recheck, input.omitSourceReferences), created: false, needsOpening: resumed.messages.length === 0 };
			}
			const queued = scheduled?.id === id ? scheduled : undefined;
			const minutes = existing?.minutes ?? queued?.minutes ?? (recheck ? record.settings.minBlockMinutes : record.settings.blockMinutes);
			const activity: StudyActivity = existing
				? { ...existing, status: "launching", launchedAt: new Date(now).toISOString() }
				: { id, goalId: goal.id, skillId: skill.id, type, status: "launching", charged: false, ...(recheck ? { recheck } : {}), minutes, localDate, tz, launchedAt: new Date(now).toISOString() };
			delete activity.chatId;
			store.update((r) => {
				r.activities = [...r.activities.filter((a) => a.id !== id), activity];
			});
			const kind: ChatKind = type === "practice" ? "practice" : "teach";
			const chat = deps.chats.createChat(title, kind === "practice" ? "practice" : undefined);
			deps.chats.stampSettings(chat.id);
			const opened: StudyActivity = { ...activity, chatId: chat.id, status: "open" };
			store.update((r) => {
				r.activities = r.activities.map((a) => (a.id === id ? opened : a));
			});
			return { activity: opened, chatId: chat.id, title: chat.title, openingText: activityOpeningText(goal, skill, type, minutes, sources, opened.recheck, input.omitSourceReferences), created: true, needsOpening: true };
		},

		/** Skip: the skill leaves Today until the next logical day. */
		skip(goalId: string, skillId: string, now: number, tz: string): void {
			requireTz(tz);
			store.update((r) => {
				if (!r.goals.some((g) => g.id === goalId && g.skills.some((s) => s.id === skillId))) throw new StudyGoalsError("Unknown goal or skill.", 404);
				const until = addDays(logicalDate(now, tz, r.settings.dayStartHour), 1);
				r.snoozes = [...r.snoozes.filter((s) => !(s.goalId === goalId && s.skillId === skillId)), { goalId, skillId, untilLocalDate: until }];
			});
		},

		/** Explicitly maps an older chat onto a skill: its attempts inform priority, never Verified. */
		mapHistorical(chatId: string, goalId: string, skillId: string, now = serverNow()): StudyEvidence[] {
			if (!deps.chats.getChat(chatId)) throw new StudyGoalsError("Unknown chat.", 404);
			store.update((r) => {
				if (!r.goals.some((g) => g.id === goalId && g.skills.some((s) => s.id === skillId))) throw new StudyGoalsError("Unknown goal or skill.", 404);
				if (r.activities.some((a) => a.chatId === chatId)) throw new StudyGoalsError("That chat already belongs to a study block.", 409);
				if (!r.historical.some((h) => h.chatId === chatId && h.goalId === goalId && h.skillId === skillId)) {
					r.historical.push({ chatId, goalId, skillId, mappedAt: new Date(now).toISOString() });
				}
			});
			return service.reconcileChat(chatId);
		},
	};
	try { adoptOrphanChats(); } catch (err) { console.error("[study-goals] could not adopt a launched chat at startup:", err); }
	return service;
}

export type StudyGoalsService = ReturnType<typeof createStudyGoalsService>;

// ─── Production wiring ──────────────────────────────────────────────────────

let production: StudyGoalsService | undefined;

/** The app's one service instance. PDF conversion and the key store load lazily. */
export function studyGoalsService(): StudyGoalsService {
	if (production) return production;
	production = createStudyGoalsService({
		store: studyGoalsStore,
		chats: {
			getChat: (id) => stores.chatStore.getChat(id),
			createChat: (title, kind) => stores.chatStore.createChat(title, kind),
			listChats: () => stores.chatStore.listChats(),
			stampSettings: (chatId) => {
				// Same birth stamp as POST /api/chats: the strong slot, verbatim.
				const strong = stores.settingsStore.readSettings()?.models?.strong;
				if (strong?.model) {
					const settings: ChatSettings = { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel };
					stores.chatStore.saveSettings(chatId, settings);
				}
			},
		},
		proposerEngine: async () => {
			const spec = resolveRoleSpec("goalProposer", stores.settingsStore.readSettings());
			if (!spec) {
				const envelope = modelsNotConfigured(["cheap"]);
				return { refused: new StudyGoalsError(envelope.error, 503, "models_not_configured", envelope) };
			}
			const keys = await import("./keys.ts");
			if (!keys.providerKeyPresent(spec.provider)) {
				const envelope = providerKeyMissing(spec.provider, ["cheap"]);
				return { refused: new StudyGoalsError(envelope.error, 503, "provider_key_missing", envelope) };
			}
			return piEngineForSpec(spec, true, undefined, () => stores.settingsStore.readSettings()?.models?.cheap?.cacheRetention);
		},
		convertPdf: async (bytes) => {
			const [pdfOps, pdfMarkdown] = await Promise.all([import("../agent/subagents/pdf-ops.ts"), import("../agent/subagents/pdf-markdown.ts")]);
			const pdf = await pdfOps.convertPdf(bytes, MAX_PDF_PAGES);
			if (pdf.kind !== "converted") return { kind: pdf.kind };
			return { kind: "converted", text: pdfMarkdown.joinPages(pdf.pages) };
		},
		resolveLearnerPath: (p) => resolveSourcePath(p),
		takeNotices: () => takeRecoveryNotices(),
	});
	return production;
}

/** The two chat-lifecycle hooks, over an injectable service (test seam). */
export function createEvidenceHooks(service: () => Pick<StudyGoalsService, "isLinked" | "reconcileChat"> & Partial<Pick<StudyGoalsService, "noteCaptureFailure">>, log: (...args: unknown[]) => void = console.error) {
	const loggedFailures = new Set<string>();
	return {
		/** Post-settle: never throws, never touches routing or prompts. Unlinked
		 *  chats return from the in-memory index without reading goals.json;
		 *  each distinct failure message is logged once per process. */
		afterSettle(chatId: string): void {
			try {
				const s = service();
				if (!s.isLinked(chatId)) return;
				try {
					s.reconcileChat(chatId);
				} catch (err) {
					s.noteCaptureFailure?.(chatId);
					throw err;
				}
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				if (loggedFailures.has(message)) return;
				loggedFailures.add(message);
				log(`[study-goals] evidence capture failed (identical failures are not logged again; first seen on ${chatId}):`, err);
			}
		},
		/** Pre-delete: returns an error message when a linked chat's evidence
		 *  could not be saved; the caller must abort the delete. */
		beforeDelete(chatId: string): string | null {
			try {
				const s = service();
				if (!s.isLinked(chatId)) return null;
				s.reconcileChat(chatId);
				return null;
			} catch (err) {
				log(`[study-goals] evidence capture before delete failed for ${chatId}:`, err);
				return `Couldn't save this session's study-goal progress, so nothing was deleted. Try again. (${err instanceof Error ? err.message : String(err)})`;
			}
		},
	};
}

const productionHooks = createEvidenceHooks(studyGoalsService);
export const studyGoalsAfterSettle = productionHooks.afterSettle;
export const studyGoalsCaptureBeforeDelete = productionHooks.beforeDelete;

/** True when a chat belongs to a study block or historical mapping. Never throws. */
export function studyGoalsIsLinked(chatId: string): boolean {
	try { return studyGoalsService().isLinked(chatId); } catch { return false; }
}

/** Startup recovery: adopt the empty chat of a launch that crashed before recording it. */
export function recoverStudyGoalsLaunches(): void {
	try { studyGoalsService().adoptOrphanChats(); } catch (err) { console.error("[study-goals] launch recovery failed:", err); }
}

/** Maps service errors to HTTP; unknown errors become a logged 500. */
export function studyGoalsErrorResponse(err: unknown, remote = false): Response {
	if (remote) {
		if (err instanceof StudyGoalsError) return iosErrorResponse(err.status);
		if (err instanceof Error && err.name === "StudyGoalsVersionError") return iosErrorResponse(409);
		if (err instanceof Error && err.name === "AbortError") return iosErrorResponse(499);
		console.error("[study-goals] iOS request failed.");
		return iosErrorResponse(500);
	}
	if (err instanceof StudyGoalsError) {
		return Response.json(err.envelope && typeof err.envelope === "object" ? err.envelope : { error: err.message, code: err.code }, { status: err.status });
	}
	if (err instanceof Error && err.name === "StudyGoalsVersionError") return Response.json({ error: err.message }, { status: 409 });
	if (err instanceof Error && err.name === "AbortError") return Response.json({ error: "Cancelled" }, { status: 499 });
	const kind = classifyFailure(err);
	if (kind) {
		console.error(`[study-goals] request failed (${kind}):`, err);
		return Response.json({ error: FAILURE_MESSAGES[kind], code: `provider_${kind.replace("-", "_")}` }, { status: FAILURE_STATUS[kind] });
	}
	console.error("[study-goals] request failed:", err);
	return Response.json({ error: err instanceof Error ? err.message : "Study goals request failed" }, { status: 500 });
}

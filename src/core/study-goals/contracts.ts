/**
 * Study Goals contracts (first slice, 2026-12). Pure types and constants.
 *
 * A study goal is one exam the learner is preparing for. Its record lives
 * in its own versioned store (data/study-goals/), separate from chats and
 * the knowledge graph. Evidence records outlive the chats that produced
 * them. Scheduling is a pure projection over goals, evidence and
 * activities (scheduler.ts); nothing here talks to a model or the disk.
 */

/** goals.json / evidence.json record version this build writes and reads. */
export const STUDY_GOALS_SCHEMA_VERSION = 2;
/** Evidence rows written with a problem fingerprint carry this version; older rows have none. */
export const STUDY_EVIDENCE_VERSION = 2;
/** Bumped when the proposal shape changes; part of the proposal cache key. */
export const PROPOSAL_SCHEMA_VERSION = 1;
/** Bumped when source parsing (PDF/Markdown/Canvas) changes; part of the cache key. */
export const PROPOSAL_PARSER_VERSION = 1;

export const DEFAULT_STUDY_SETTINGS: StudySettings = {
	dailyMinutes: 45,
	blockMinutes: 10,
	minBlockMinutes: 5,
	dayStartHour: 4,
	mockTarget: 0.8,
};

export interface StudySettings {
	/** Daily study budget for the whole Today queue, across every exam. */
	dailyMinutes: number;
	/** Default block length. */
	blockMinutes: number;
	/** The shortest block worth scheduling; the last block may shrink to this. */
	minBlockMinutes: number;
	/** Logical-day rollover hour (flashcards dayBounds semantics). */
	dayStartHour: number;
	/** Rehearsal target score (fraction). */
	mockTarget: number;
}

// ─── Sources and proposals ──────────────────────────────────────────────────

export type StudySourceKind = "pdf" | "markdown" | "text" | "canvas-brief" | "canvas-file";

/** One imported source. id is the SHA-256 of its original bytes, so a
 * repeated import of the same bytes is the same source. */
export interface StudySource {
	id: string;
	name: string;
	kind: StudySourceKind;
	bytes: number;
	importedAt: string;
	/** Converted text the proposer read (kept so a re-proposal needs no re-parse). */
	textChars: number;
	excluded?: boolean;
	canvas?: { examSlug: string; courseCode: string | null; manifestPath: string };
}

/** A short quote from a source supporting one proposed fact. */
export interface SourceEvidence {
	sourceId: string;
	quote: string;
	/** Free-form locator such as "page 2" or "EXAM_BRIEF.md". */
	locator?: string;
}

export type ExamItemType = "problem" | "multiple-choice" | "short-answer" | "other";

export interface ExamPart {
	label: string;
	points: number;
	itemCount?: number;
	itemType: ExamItemType;
	evidence: SourceEvidence[];
}

export interface ProposedSkill {
	/** Stable within the proposal; becomes the skill id on confirmation. */
	key: string;
	name: string;
	description?: string;
	/** Share of the exam's points, 0..100. */
	weight: number;
	partLabels: string[];
	evidence: SourceEvidence[];
}

/** What the proposer extracts from the sources. Separate from the graph. */
export interface ExamProposal {
	title: string;
	course?: string;
	/** YYYY-MM-DD and optional HH:MM in the learner's zone; null when no date was found. */
	date: { value: string; time?: string; evidence: SourceEvidence[] } | null;
	format: { description: string; parts: ExamPart[] };
	skills: ProposedSkill[];
}

/** One cached proposer run, keyed by source bytes + parser/schema version. */
export interface ProposalRecord {
	key: string;
	sourceIds: string[];
	createdAt: string;
	model: string | null;
	proposal: ExamProposal;
}

// ─── Goals ──────────────────────────────────────────────────────────────────

/** A confirmed deadline. Date-only deadlines fall at the end of the exam
 * day (next midnight in tz) unless a time is confirmed. */
export interface GoalDeadline {
	date: string;
	time?: string;
	tz: string;
}

export interface StudySkill {
	id: string;
	name: string;
	description?: string;
	/** Confirmed share of the exam's points, 0..100. */
	weight: number;
	partLabels: string[];
	evidence: SourceEvidence[];
	order: number;
	itemType?: "multiple-choice" | "problem";
}

export type MasterySectionKind = "true-false" | "multiple-choice" | "problem";

export interface MasterySection {
	kind: MasterySectionKind;
	count: number;
	points: number;
	minutesEach: number;
}

/** The Mastery Exam's shape for one course. */
export interface MasteryFormat {
	sections: MasterySection[];
	/** Course rules handed to the question writer. */
	notes: string;
}

export type GoalStatus = "active" | "paused";

export interface StudyGoal {
	id: string;
	title: string;
	course?: string;
	status: GoalStatus;
	/** null = undated goal: scheduled without a deadline boost. */
	deadline: GoalDeadline | null;
	/** The learner's zone when the goal was confirmed (used for undated goals and historical rows). */
	tz?: string;
	format: { description: string; parts: ExamPart[] };
	skills: StudySkill[];
	sourceIds: string[];
	/** The proposal this goal was confirmed from (repeat-import dedupe key). */
	proposalKey: string;
	scopeNeedsConfirmation?: boolean;
	mockTarget: number;
	/** Absent = the course default. */
	mastery?: MasteryFormat;
	createdAt: string;
	confirmedAt: string;
}

// ─── Activities, attempts and evidence ──────────────────────────────────────

/** Fixed per chat: teach opens a Teaching chat, practice a Practice chat. */
export type ActivityType = "teach" | "practice";

export type ActivityStatus = "launching" | "open";

/** One launched block. id is stable: `${localDate}:${goalId}:${skillId}:${type}`. */
export interface StudyActivity {
	id: string;
	goalId: string;
	skillId: string;
	type: ActivityType;
	/** Absent only while launching (crash window before the chat exists). */
	chatId?: string;
	status: ActivityStatus;
	minutes: number;
	localDate: string;
	tz: string;
	launchedAt: string;
	/** Older activities omit this field and retain their recorded usage. */
	charged?: boolean;
	recheck?: boolean;
}

export type AttemptOutcome = "solved" | "solvedWithHints" | "movedOn" | "surrendered" | "dismissed";

/** One recorded practice attempt. attemptId = `${chatId}:${problemToolCallId}`.
 * skillId comes from the activity at launch, never inferred from content. */
export interface StudyEvidence {
	attemptId: string;
	goalId: string;
	skillId: string;
	activityType: ActivityType;
	firstAttempt: boolean;
	aided: boolean;
	outcome: AttemptOutcome;
	localDate: string;
	tz: string;
	/** Explicitly mapped historical session: informs priority, never grants Verified. */
	historical?: true;
	recheck?: true;
	recordedAt: string;
	/** 2 = written with a problem fingerprint. Absent = legacy row. */
	evidenceVersion?: number;
	/** Hash of the normalized posed statement. A repeat per goal and skill never verifies. Missing on a v2 row = not fresh. */
	fingerprint?: string;
	/** The skill is the launching block's; the problem text was never checked against it. */
	skillCheck?: "unchecked";
}

/** A skip: the skill leaves Today until this logical date. */
export interface StudySnooze {
	goalId: string;
	skillId: string;
	untilLocalDate: string;
}

/** An explicit mapping of an older chat onto one skill (priority only). */
export interface HistoricalMapping {
	chatId: string;
	goalId: string;
	skillId: string;
	mappedAt: string;
}

/** data/study-goals/goals.json */
export interface StudyGoalsRecord {
	version: number;
	settings: StudySettings;
	sources: StudySource[];
	goals: StudyGoal[];
	activities: StudyActivity[];
	snoozes: StudySnooze[];
	historical: HistoricalMapping[];
	/** Topics failed in a Mastery Exam, derived on read; never persisted. */
	examMisses?: Record<string, ExamMiss[]>;
	/** Derived priority signals from the latest submitted rehearsal. */
	rehearsalMisses?: Record<string, string[]>;
	/** Skills under the pass line in the latest imported practice exam attempt, weakest first, until a later clean solve. Derived on read; never persisted. */
	examWeak?: Record<string, string[]>;
}

/** A topic under the topic bar in a failed Mastery Exam. */
export interface ExamMiss {
	skillId: string;
	localDate: string;
	recordedAt: string;
}

/** Minutes spent in one submitted practice or Mastery Exam (study-goals/exam-time.json). */
export interface ExamTime {
	id: string;
	localDate: string;
	minutes: number;
}

export interface MasteryTopicScore {
	skillId: string;
	score: number;
	questions: number;
}

export interface MasteryOutcome {
	passed: boolean;
	topics: MasteryTopicScore[];
	/** Started with "I want this anyway", before every topic was Verified. */
	beforeReady: boolean;
	localDate: string;
}

export interface MasterySummary {
	/** Every topic is Verified and the exam is not passed yet. */
	unlocked: boolean;
	inProgress: boolean;
	questions: number;
	minutes: number;
	mastered?: { localDate: string; score: number };
	/** The latest submitted exam. */
	last?: { passed: boolean; score: number; topics: MasteryTopicScore[]; beforeReady: boolean };
}

export type TopicMedal = "bronze" | "silver" | "gold";

/** data/study-goals/evidence.json */
export interface StudyEvidenceRecord {
	version: number;
	evidence: StudyEvidence[];
}

// ─── Projections (scheduler / verification output) ─────────────────────────

export type SkillStatus = "gap" | "learning" | "reopened" | "verified";

export type BlockReason = "deadline48h" | "gap" | "review" | "recheck";

export interface TodayBlock {
	/** Stable id; equals the activity id once launched. */
	id: string;
	goalId: string;
	skillId: string;
	type: ActivityType;
	minutes: number;
	reason: BlockReason;
	/** Epoch ms of the goal's deadline, when dated. */
	deadlineAt: number | null;
	/** Set when this block was already launched today. */
	chatId?: string;
	recheck?: boolean;
}

export interface TodayQueue {
	localDate: string;
	tz: string;
	budgetMinutes: number;
	usedMinutes: number;
	/** Launched today, in launch order. */
	done: TodayBlock[];
	/** Still to do today, in order. */
	upcoming: TodayBlock[];
}

export interface SkillProgress {
	skillId: string;
	status: SkillStatus;
	attempts: number;
	lastLocalDate: string | null;
	lastCleanLocalDate?: string;
	cleanSolves?: number;
	/** Verified needs a clean solve on a later day than this. */
	anchorLocalDate?: string;
	/** The anchor is a miss. */
	anchorMissed?: boolean;
}

export interface GoalProgress {
	goalId: string;
	verified: number;
	total: number;
	/** Verified weight share, 0..100. */
	verifiedWeight: number;
	skills: SkillProgress[];
	/** Epoch ms, null when undated. */
	deadlineAt: number | null;
	past: boolean;
}

export type RehearsalItem =
	| { id: string; skillId: string; kind: "multiple-choice"; question: string; choices: string[] }
	| { id: string; skillId: string; kind: "problem"; question: string };

export interface RehearsalVerdict {
	itemId: string;
	correct: boolean;
	solution: string;
	/** Mastery Exam only: 0..1 and, for open questions, a note. */
	credit?: number;
	feedback?: string;
}

export interface RehearsalResult {
	submittedAt: string;
	score: number;
	verdicts: RehearsalVerdict[];
	mastery?: MasteryOutcome;
}

export interface RehearsalView {
	id: string;
	items: RehearsalItem[];
	/** Time left on the countdown when this view was built. */
	secondsLeft?: number;
	result?: RehearsalResult;
}

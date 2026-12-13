/**
 * Filesystem adapter for Study Goals (data/study-goals/ under LH_DATA_DIR).
 *
 *   goals.json        StudyGoalsRecord, versioned, atomic replace
 *   evidence.json     StudyEvidenceRecord, versioned, atomic replace,
 *                     append-only by attemptId (never deleted with chats)
 *   proposals/<key>.json  cached proposer runs
 *   mastery/<goal>.json  every Mastery Exam sat for a goal, and questions already shown
 *   practice-exams/<goal>.json  imported *.exam.json files, drafts and graded attempts
 *   exam-time.json    minutes spent in submitted exams (counts toward the streak)
 *   sources/<id>.md   converted source text, keyed by SHA-256 of bytes
 *
 * Single-process writer: mutations are synchronous read-modify-write, so
 * two calls in one Node process cannot interleave. Reads refuse records
 * stamped newer than this build, so a downgraded app never rewrites them.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STUDY_GOALS_DIR, STUDY_REHEARSALS_SUBDIR } from "../../config.ts";
import {
	DEFAULT_STUDY_SETTINGS,
	STUDY_GOALS_SCHEMA_VERSION,
	type ExamTime,
	type ProposalRecord,
	type StudyEvidence,
	type StudyEvidenceRecord,
	type StudyGoalsRecord,
} from "../core/study-goals/contracts.ts";
import type { StoredPracticeExams } from "../core/study-goals/practice-exam.ts";
import type { StoredMastery, StoredRehearsal } from "../server/study-rehearsal.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { prepareStoredWrite, readStoredFile } from "./stored-data.ts";

export class StudyGoalsVersionError extends Error {
	constructor(file: string, version: unknown) {
		super(`${path.basename(file)} was written by a newer LearnHarness (version ${String(version)}). Update the app to open Study Goals.`);
		this.name = "StudyGoalsVersionError";
	}
}

export interface StudyGoalsStore {
	readRehearsal(goalId: string): StoredRehearsal | null;
	writeRehearsal(rehearsal: StoredRehearsal): void;
	read(): StudyGoalsRecord;
	readMastery(goalId: string): StoredMastery | null;
	writeMastery(mastery: StoredMastery): void;
	readPracticeExams(goalId: string): StoredPracticeExams | null;
	writePracticeExams(stored: StoredPracticeExams): void;
	readExamTime(): ExamTime[];
	/** Adds the row unless its exam is already recorded. */
	addExamTime(row: ExamTime): void;
	/** Read-modify-write under one synchronous call; returns the saved record. */
	update(mutate: (record: StudyGoalsRecord) => void): StudyGoalsRecord;
	readEvidence(): StudyEvidence[];
	/** Adds rows whose attemptId is new; existing attempts are never rewritten. Returns rows added. */
	appendEvidence(rows: readonly StudyEvidence[]): StudyEvidence[];
	readProposal(key: string): ProposalRecord | null;
	writeProposal(record: ProposalRecord): void;
	readSourceText(id: string): string | null;
	writeSourceText(id: string, text: string): void;
	/** Chat ids linked to a study block or an explicit historical mapping.
	 *  Served from memory; rebuilt only after a goals.json write through any
	 *  store instance for the same directory in this process. */
	linkedChatIds(): ReadonlySet<string>;
}

/** A Next page and a route handler can load separate copies of this module.
 *  Share invalidation across both bundles in the single writer process. */
const linkedIndexKey = Symbol.for("learnharness.study-goals.linked-chats");
const shared = globalThis as typeof globalThis & { [linkedIndexKey]?: Map<string, ReadonlySet<string>> };
const linkedIndex = shared[linkedIndexKey] ??= new Map<string, ReadonlySet<string>>();

/** SHA-256 of empty input: what early builds stored for every PDF (bytes were hashed after conversion detached them). */
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const SAFE_KEY = /^[a-zA-Z0-9_-]{1,128}$/;

function emptyRecord(): StudyGoalsRecord {
	return { version: STUDY_GOALS_SCHEMA_VERSION, settings: { ...DEFAULT_STUDY_SETTINGS }, sources: [], goals: [], activities: [], snoozes: [], historical: [] };
}

function readJson(file: string): unknown {
	return readStoredFile(file, JSON.parse)?.value; // reads never write: backups happen before a write
}

function checkVersion(file: string, raw: { version?: unknown }): void {
	if (typeof raw.version === "number" && raw.version > STUDY_GOALS_SCHEMA_VERSION) throw new StudyGoalsVersionError(file, raw.version);
}

export function createStudyGoalsStore(dir: string = STUDY_GOALS_DIR): StudyGoalsStore {
	const goalsFile = path.join(/* turbopackIgnore: true */ dir, "goals.json");
	const evidenceFile = path.join(/* turbopackIgnore: true */ dir, "evidence.json");
	const proposalsDir = path.join(/* turbopackIgnore: true */ dir, "proposals");
	const rehearsalsDir = path.join(/* turbopackIgnore: true */ dir, STUDY_REHEARSALS_SUBDIR);
	const sourcesDir = path.join(/* turbopackIgnore: true */ dir, "sources");
	const practiceDir = path.join(/* turbopackIgnore: true */ dir, "practice-exams");
	const masteryDir = path.join(/* turbopackIgnore: true */ dir, "mastery");
	const examTimeFile = path.join(/* turbopackIgnore: true */ dir, "exam-time.json");
	const readExamTime = (): ExamTime[] => (readJson(examTimeFile) as { exams?: ExamTime[] } | undefined)?.exams ?? [];
	const write = (file: string, value: unknown) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const name = path.basename(file);
		const versioned = name === "goals.json" || name === "evidence.json";
		prepareStoredWrite(file, JSON.parse, {
			versionOf: versioned
				? (previous) => {
					const version = (previous as { version?: number } | null)?.version ?? 1;
					return version < STUDY_GOALS_SCHEMA_VERSION ? version : undefined;
				}
				: undefined,
		});
		writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`);
	};
	const read = (): StudyGoalsRecord => {
		const raw = readJson(goalsFile) as Partial<StudyGoalsRecord> | undefined;
		if (!raw) return emptyRecord();
		checkVersion(goalsFile, raw);
		const base = emptyRecord();
		const sources = raw.sources ?? [];
		const goals = raw.goals ?? [];
		rekeyEmptyHashSource(sources, goals);
		return {
			version: STUDY_GOALS_SCHEMA_VERSION,
			settings: { ...base.settings, ...(raw.settings ?? {}) },
			sources,
			goals,
			activities: raw.activities ?? [],
			snoozes: raw.snoozes ?? [],
			historical: raw.historical ?? [],
		};
	};
	/** Sources saved under the empty-file hash (a PDF whose bytes had been detached) get a key from their stored text,
	 *  so later PDFs no longer collide with them. Runs on every read; persists with the next update. */
	const rekeyEmptyHashSource = (sources: StudyGoalsRecord["sources"], goals: StudyGoalsRecord["goals"]) => {
		const legacy = sources.find((s) => s.id === EMPTY_SHA256 && s.bytes === 0 && s.textChars > 0);
		if (!legacy) return;
		const file = (id: string) => path.join(/* turbopackIgnore: true */ sourcesDir, `${id}.md`);
		let text: string;
		try {
			text = fs.readFileSync(file(EMPTY_SHA256), "utf-8");
		} catch {
			return; // no text to key from; leave as is
		}
		const id = createHash("sha256").update(text).digest("hex");
		if (!fs.existsSync(file(id))) writeFileAtomicSync(file(id), text);
		if (sources.some((s) => s.id === id)) {
			sources.splice(sources.indexOf(legacy), 1);
		} else {
			legacy.id = id;
		}
		for (const g of goals) g.sourceIds = [...new Set(g.sourceIds.map((x) => (x === EMPTY_SHA256 ? id : x)))];
	};
	const readEvidence = (): StudyEvidence[] => {
		const raw = readJson(evidenceFile) as Partial<StudyEvidenceRecord> | undefined;
		if (!raw) return [];
		checkVersion(evidenceFile, raw);
		return raw.evidence ?? [];
	};
	return {
		readRehearsal(goalId) {
			if (!SAFE_KEY.test(goalId)) return null;
			return (readJson(path.join(/* turbopackIgnore: true */ rehearsalsDir, `${goalId}.json`)) as StoredRehearsal | undefined) ?? null;
		},
		writeRehearsal(rehearsal) {
			if (!SAFE_KEY.test(rehearsal.goalId)) throw new Error("Invalid rehearsal goal id");
			write(path.join(/* turbopackIgnore: true */ rehearsalsDir, `${rehearsal.goalId}.json`), rehearsal);
		},
		read,
		readMastery(goalId) {
			if (!SAFE_KEY.test(goalId)) return null;
			return (readJson(path.join(/* turbopackIgnore: true */ masteryDir, `${goalId}.json`)) as StoredMastery | undefined) ?? null;
		},
		writeMastery(mastery) {
			if (!SAFE_KEY.test(mastery.goalId)) throw new Error("Invalid mastery goal id");
			write(path.join(/* turbopackIgnore: true */ masteryDir, `${mastery.goalId}.json`), mastery);
		},
		readPracticeExams(goalId) {
			if (!SAFE_KEY.test(goalId)) return null;
			return (readJson(path.join(/* turbopackIgnore: true */ practiceDir, `${goalId}.json`)) as StoredPracticeExams | undefined) ?? null;
		},
		writePracticeExams(stored) {
			if (!SAFE_KEY.test(stored.goalId)) throw new Error("Invalid practice exam goal id");
			write(path.join(/* turbopackIgnore: true */ practiceDir, `${stored.goalId}.json`), stored);
		},
		readExamTime,
		addExamTime(row) {
			const exams = readExamTime();
			if (!exams.some((exam) => exam.id === row.id)) write(examTimeFile, { exams: [...exams, row] });
		},
		update(mutate) {
			const record = read();
			mutate(record);
			record.version = STUDY_GOALS_SCHEMA_VERSION;
			linkedIndex.delete(dir);
			write(goalsFile, record);
			linkedIndex.delete(dir);
			return record;
		},
		linkedChatIds() {
			let ids = linkedIndex.get(dir);
			if (!ids) {
				const record = read();
				ids = new Set([...record.activities.map((a) => a.chatId).filter((id): id is string => !!id), ...record.historical.map((h) => h.chatId)]);
				linkedIndex.set(dir, ids);
			}
			return ids;
		},
		readEvidence,
		appendEvidence(rows) {
			const existing = readEvidence();
			const known = new Set(existing.map((e) => e.attemptId));
			const added: StudyEvidence[] = [];
			for (const row of rows) {
				if (known.has(row.attemptId)) continue;
				known.add(row.attemptId);
				added.push(row);
			}
			if (added.length) write(evidenceFile, { version: STUDY_GOALS_SCHEMA_VERSION, evidence: [...existing, ...added] } satisfies StudyEvidenceRecord);
			return added;
		},
		readProposal(key) {
			if (!SAFE_KEY.test(key)) return null;
			return (readJson(path.join(/* turbopackIgnore: true */ proposalsDir, `${key}.json`)) as ProposalRecord | undefined) ?? null;
		},
		writeProposal(record) {
			if (!SAFE_KEY.test(record.key)) throw new Error("Invalid proposal key");
			write(path.join(/* turbopackIgnore: true */ proposalsDir, `${record.key}.json`), record);
		},
		readSourceText(id) {
			if (!SAFE_KEY.test(id)) return null;
			try {
				return fs.readFileSync(path.join(/* turbopackIgnore: true */ sourcesDir, `${id}.md`), "utf-8");
			} catch {
				return null;
			}
		},
		writeSourceText(id, text) {
			if (!SAFE_KEY.test(id)) throw new Error("Invalid source id");
			fs.mkdirSync(sourcesDir, { recursive: true });
			writeFileAtomicSync(path.join(/* turbopackIgnore: true */ sourcesDir, `${id}.md`), text);
		},
	};
}

export const studyGoalsStore: StudyGoalsStore = createStudyGoalsStore();

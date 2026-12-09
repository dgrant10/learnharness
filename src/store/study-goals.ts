/**
 * Filesystem adapter for Study Goals (data/study-goals/ under LH_DATA_DIR).
 *
 *   goals.json        StudyGoalsRecord, versioned, atomic replace
 *   evidence.json     StudyEvidenceRecord, versioned, atomic replace,
 *                     append-only by attemptId (never deleted with chats)
 *   proposals/<key>.json  cached proposer runs
 *   sources/<id>.md   converted source text, keyed by SHA-256 of bytes
 *
 * Single-process writer: mutations are synchronous read-modify-write, so
 * two calls in one Node process cannot interleave. Reads refuse records
 * stamped newer than this build, so a downgraded app never rewrites them.
 */
import fs from "node:fs";
import path from "node:path";
import { STUDY_GOALS_DIR } from "../../config.ts";
import {
	DEFAULT_STUDY_SETTINGS,
	STUDY_GOALS_SCHEMA_VERSION,
	type ProposalRecord,
	type StudyEvidence,
	type StudyEvidenceRecord,
	type StudyGoalsRecord,
} from "../core/study-goals/contracts.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export class StudyGoalsVersionError extends Error {
	constructor(file: string, version: unknown) {
		super(`${path.basename(file)} was written by a newer LearnHarness (version ${String(version)}). Update the app to open Study Goals.`);
		this.name = "StudyGoalsVersionError";
	}
}

export interface StudyGoalsStore {
	read(): StudyGoalsRecord;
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

/** Per-directory linked-chat index shared by every store instance in the
 *  process (one writer process; writes invalidate it). */
const linkedIndex = new Map<string, ReadonlySet<string>>();

const SAFE_KEY = /^[a-zA-Z0-9_-]{1,128}$/;

function emptyRecord(): StudyGoalsRecord {
	return { version: STUDY_GOALS_SCHEMA_VERSION, settings: { ...DEFAULT_STUDY_SETTINGS }, sources: [], goals: [], activities: [], snoozes: [], historical: [] };
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf-8"));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}

function checkVersion(file: string, raw: { version?: unknown }): void {
	if (typeof raw.version === "number" && raw.version > STUDY_GOALS_SCHEMA_VERSION) throw new StudyGoalsVersionError(file, raw.version);
}

export function createStudyGoalsStore(dir: string = STUDY_GOALS_DIR): StudyGoalsStore {
	const goalsFile = path.join(/* turbopackIgnore: true */ dir, "goals.json");
	const evidenceFile = path.join(/* turbopackIgnore: true */ dir, "evidence.json");
	const proposalsDir = path.join(/* turbopackIgnore: true */ dir, "proposals");
	const sourcesDir = path.join(/* turbopackIgnore: true */ dir, "sources");
	const write = (file: string, value: unknown) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`);
	};
	const read = (): StudyGoalsRecord => {
		const raw = readJson(goalsFile) as Partial<StudyGoalsRecord> | undefined;
		if (!raw) return emptyRecord();
		checkVersion(goalsFile, raw);
		const base = emptyRecord();
		return {
			version: STUDY_GOALS_SCHEMA_VERSION,
			settings: { ...base.settings, ...(raw.settings ?? {}) },
			sources: raw.sources ?? [],
			goals: raw.goals ?? [],
			activities: raw.activities ?? [],
			snoozes: raw.snoozes ?? [],
			historical: raw.historical ?? [],
		};
	};
	const readEvidence = (): StudyEvidence[] => {
		const raw = readJson(evidenceFile) as Partial<StudyEvidenceRecord> | undefined;
		if (!raw) return [];
		checkVersion(evidenceFile, raw);
		return raw.evidence ?? [];
	};
	return {
		read,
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

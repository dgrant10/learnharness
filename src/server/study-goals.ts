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
 * chat it never got. A crash between chat creation and the second write can
 * leave one orphan empty chat; it is never double-counted.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import type { ChatKind, ChatRecord, ChatSettings } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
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
	goalProgress,
	isAnswerKeyPath,
	isValidTimeZone,
	logicalDate,
	parseCanvasManifest,
	parseConfirmation,
	sanitizeProposal,
	skillProgress,
	type ActivityType,
	type CanvasManifestSummary,
	type GoalProgress,
	type ProposalRecord,
	type StudyActivity,
	type StudyEvidence,
	type StudyGoal,
	type StudyGoalsRecord,
	type StudySettings,
	type StudySource,
	type StudySourceKind,
	type TodayQueue,
} from "../core/study-goals/index.ts";
import type { PiEngine } from "../agent/models.ts";
import { proposeExamScope, type ProposerSource } from "../agent/subagents/goal-proposer.ts";
import { studyGoalsStore, type StudyGoalsStore } from "../store/study-goals.ts";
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
		/** Stamp the new chat's model settings (the strong-slot birth stamp). */
		stampSettings(chatId: string): void;
	};
	/** The goalProposer engine (cheap slot), or a refusal. Read fresh per run. */
	proposerEngine(): Promise<PiEngine | { refused: StudyGoalsError }>;
	convertPdf(bytes: Uint8Array): Promise<PdfResult>;
	/** Resolve a learner path through the file-access policy, or throw. */
	resolveLearnerPath(p: string): string;
	onUsage?(usage: Usage, model: string): void;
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
	goals: StudyGoal[];
	progress: GoalProgress[];
	settings: StudySettings;
	sources: StudySource[];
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
			if (existing) saved = existing;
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

	const service = {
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

		/** Cached by source bytes + parser/schema version: a repeat costs no model call. */
		async propose(sourceIds: readonly string[], signal?: AbortSignal): Promise<{ record: ProposalRecord; cached: boolean }> {
			const ids = [...new Set(sourceIds)];
			if (ids.length === 0) throw new StudyGoalsError("Import at least one source first.", 400);
			const record = store.read();
			const known = ids.map((id) => record.sources.find((s) => s.id === id));
			if (known.some((s) => !s)) throw new StudyGoalsError("Unknown source.", 404);
			const key = proposalKeyFor(ids);
			const cached = store.readProposal(key);
			if (cached) return { record: cached, cached: true };
			const engine = await deps.proposerEngine();
			if ("refused" in engine) throw engine.refused;
			const inputs: ProposerSource[] = known.map((s) => ({ id: s!.id, name: s!.name, text: store.readSourceText(s!.id) ?? "" }));
			const { raw, model } = await proposeExamScope({ engine, sources: inputs, signal, onUsage: deps.onUsage });
			const saved: ProposalRecord = { key, sourceIds: ids.sort(), createdAt: new Date().toISOString(), model, proposal: sanitizeProposal(raw, ids) };
			store.writeProposal(saved);
			return { record: saved, cached: false };
		},

		readProposal(key: string): ProposalRecord | null {
			return store.readProposal(key);
		},

		/** Confirms a proposal into a goal. A second confirm of the same proposal returns the existing goal. */
		confirm(body: unknown, now = serverNow()): { goal: StudyGoal; duplicate: boolean } {
			const key = (body as { proposalKey?: unknown } | null)?.proposalKey;
			const proposal = typeof key === "string" ? store.readProposal(key) : null;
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
				const parsed = parseConfirmation({ ...(body as object), proposalKey: goal.proposalKey }, goal.sourceIds);
				if ("error" in parsed) throw new StudyGoalsError(parsed.error, 400);
				const used = new Set(goal.skills.map((s) => s.id));
				let next = goal.skills.length + 1;
				goal.title = parsed.title;
				if (parsed.course) goal.course = parsed.course; else delete goal.course;
				goal.deadline = parsed.deadline;
				if (parsed.tz) goal.tz = parsed.tz;
				goal.format = parsed.format;
				goal.skills = parsed.skills.map((s, i) => {
					let id = s.id && used.has(s.id) ? s.id : undefined;
					if (!id) { while (used.has(`s${next}`)) next++; id = `s${next}`; used.add(id); }
					return { ...s, id, order: i };
				});
				goal.confirmedAt = new Date(now).toISOString();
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

		/** Idempotent: records evidence from one chat's practice attempts. Unlinked chats return early without disk reads. */
		reconcileChat(chatId: string): StudyEvidence[] {
			if (!store.linkedChatIds().has(chatId)) return [];
			return store.appendEvidence(chatEvidence(chatId, store.read()));
		},

		reconcileAll(): StudyEvidence[] {
			const record = store.read();
			const ids = new Set([...record.activities.map((a) => a.chatId).filter((id): id is string => !!id), ...record.historical.map((h) => h.chatId)]);
			return store.appendEvidence([...ids].flatMap((id) => chatEvidence(id, record)));
		},

		today(now: number, tz: string): TodayView {
			requireTz(tz);
			service.reconcileAll();
			const record = store.read();
			const evidence = store.readEvidence();
			return {
				queue: buildToday(record, evidence, now, tz),
				goals: record.goals,
				progress: record.goals.map((g) => goalProgress(record, evidence, g, now)),
				settings: record.settings,
				sources: record.sources,
			};
		},

		/** Opens (or resumes) the one fixed-kind chat for a block. Topic choice:
		 *  any skill may be launched; it counts against today's budget. */
		launch(input: { goalId: string; skillId: string; type?: ActivityType }, now: number, tz: string): LaunchResult {
			requireTz(tz);
			const record = store.read();
			const goal = record.goals.find((g) => g.id === input.goalId);
			const skill = goal?.skills.find((s) => s.id === input.skillId);
			if (!goal || !skill) throw new StudyGoalsError("Unknown goal or skill.", 404);
			const localDate = logicalDate(now, tz, record.settings.dayStartHour);
			const evidence = store.readEvidence().filter((e) => e.goalId === goal.id);
			const teachDates = record.activities.filter((a) => a.goalId === goal.id && a.skillId === skill.id && a.type === "teach" && a.status === "open").map((a) => a.localDate);
			// Without an explicit type, resume today's block for this skill if one exists
			// (launching a teach block would otherwise flip the derived type to practice).
			const todays = record.activities.find((a) => a.goalId === goal.id && a.skillId === skill.id && a.localDate === localDate);
			const type: ActivityType = input.type ?? todays?.type ?? (skillProgress(skill.id, evidence, teachDates).status === "gap" ? "teach" : "practice");
			const id = blockId(localDate, goal.id, skill.id, type);
			const sources = record.sources.filter((s) => goal.sourceIds.includes(s.id));
			const title = activityTitle(goal, skill, type);
			const existing = record.activities.find((a) => a.id === id);
			const resumed = existing?.chatId ? deps.chats.getChat(existing.chatId) : null;
			if (existing?.chatId && resumed) {
				return { activity: existing, chatId: existing.chatId, title, openingText: activityOpeningText(goal, skill, type, existing.minutes, sources), created: false, needsOpening: resumed.messages.length === 0 };
			}
			const queued = buildToday(record, store.readEvidence(), now, tz).upcoming.find((b) => b.id === id);
			const minutes = existing?.minutes ?? queued?.minutes ?? record.settings.blockMinutes;
			const activity: StudyActivity = existing
				? { ...existing, status: "launching" }
				: { id, goalId: goal.id, skillId: skill.id, type, status: "launching", minutes, localDate, tz, launchedAt: new Date(now).toISOString() };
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
			return { activity: opened, chatId: chat.id, title: chat.title, openingText: activityOpeningText(goal, skill, type, minutes, sources), created: true, needsOpening: true };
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
	});
	return production;
}

/** The two chat-lifecycle hooks, over an injectable service (test seam). */
export function createEvidenceHooks(service: () => Pick<StudyGoalsService, "isLinked" | "reconcileChat">, log: (...args: unknown[]) => void = console.error) {
	const loggedFailures = new Set<string>();
	return {
		/** Post-settle: never throws, never touches routing or prompts. Unlinked
		 *  chats return from the in-memory index without reading goals.json;
		 *  each distinct failure message is logged once per process. */
		afterSettle(chatId: string): void {
			try {
				const s = service();
				if (!s.isLinked(chatId)) return;
				s.reconcileChat(chatId);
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

/** Maps service errors to HTTP; unknown errors become a logged 500. */
export function studyGoalsErrorResponse(err: unknown): Response {
	if (err instanceof StudyGoalsError) {
		return Response.json(err.envelope && typeof err.envelope === "object" ? err.envelope : { error: err.message, code: err.code }, { status: err.status });
	}
	if (err instanceof Error && err.name === "StudyGoalsVersionError") return Response.json({ error: err.message }, { status: 409 });
	if (err instanceof Error && err.name === "AbortError") return Response.json({ error: "Cancelled" }, { status: 499 });
	console.error("[study-goals] request failed:", err);
	return Response.json({ error: err instanceof Error ? err.message : "Study goals request failed" }, { status: 500 });
}

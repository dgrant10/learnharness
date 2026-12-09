/**
 * Reader for the Canvas Study plugin's exam bundle (pure).
 *
 * The plugin writes `<archive>/<course>/_exams/<slug>/exam-manifest.json`
 * (schemaVersion 1) beside `EXAM_BRIEF.md`. This module turns a parsed
 * manifest into the list of local text files Study Goals may read, coded
 * against plugins/canvas-study/src/shared/contracts.ts and exam-bundle.ts on
 * feat/canvas-study. Answer keys are never read: entries flagged
 * `answerKey: true` (or the string "true"), and any path with a segment
 * named `_answer-keys` (case-insensitive), are skipped. The server also
 * checks each file's real path, so a symlink into such a folder is skipped. DOCX/PPTX are read only through the
 * plugin's companion Markdown; this module never converts them.
 */

import type { StudySource } from "./contracts.ts";
import { isValidTimeZone, zonedDateTime } from "./time.ts";

export interface CanvasManifestEntry {
	/** Absolute path the plugin recorded. */
	path: string;
	name: string;
	origin: "file" | "page";
}

export interface CanvasManifestSummary {
	schemaVersion: number;
	course: { name: string; courseCode: string | null };
	exam: { title: string; slug: string; dueAt: string | null; pointsPossible: number | null };
	entries: CanvasManifestEntry[];
	skippedAnswerKeys: number;
}

const READABLE = /\.(md|markdown|txt|pdf)$/i;

export function isAnswerKeyPath(p: string): boolean {
	return p.split(/[\\/]+/).some((segment) => segment.toLowerCase() === "_answer-keys");
}

export function isStudyAnswerKeyName(name: string): boolean {
	return isAnswerKeyPath(name) || /(?:^|[^a-z])(?:answers?[-_ .]*keys?|solutions?|solved)(?:[^a-z]|$)/i.test(name);
}

export function isEligibleStudySource<T extends Pick<StudySource, "name" | "excluded">>(source: T | undefined): source is T {
	return !!source && !source.excluded && !isStudyAnswerKeyName(source.name);
}

export function isSuspiciousStudySourceName(name: string): boolean {
	return isStudyAnswerKeyName(name) || /(?:^|[^a-z])(?:past|prior|previous|old|practice|sample)[-_ .]*(?:final|exams?|midterms?|tests?)(?:[^a-z]|$)/i.test(name);
}

/** answerKey may arrive as a boolean or a string ("true", any case). */
export function isAnswerKeyFlag(v: unknown): boolean {
	return v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseCanvasManifest(raw: unknown): CanvasManifestSummary | { error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "exam-manifest.json is not an object" };
	const m = raw as Record<string, unknown>;
	const schemaVersion = num(m.schemaVersion);
	if (schemaVersion !== 1) return { error: `Unsupported exam-manifest schemaVersion ${String(m.schemaVersion)}` };
	const exam = (m.exam ?? {}) as Record<string, unknown>;
	const course = (m.course ?? {}) as Record<string, unknown>;
	const title = str(exam.title);
	const slug = str(exam.slug);
	if (!title || !slug) return { error: "exam-manifest.json has no exam title or slug" };
	const entries: CanvasManifestEntry[] = [];
	let skippedAnswerKeys = 0;
	const consider = (entry: Record<string, unknown>, origin: CanvasManifestEntry["origin"], candidates: unknown[], name: string) => {
		const paths = candidates.map(str).filter((p): p is string => p !== null);
		if (isAnswerKeyFlag(entry.answerKey) || paths.some(isAnswerKeyPath)) {
			skippedAnswerKeys++;
			return;
		}
		const readable = paths.find((p) => READABLE.test(p));
		if (readable) entries.push({ path: readable, name, origin });
	};
	for (const f of Array.isArray(m.files) ? m.files : []) {
		if (!f || typeof f !== "object") continue;
		const file = f as Record<string, unknown>;
		consider(file, "file", [file.companionMarkdownPath, file.localPath], str(file.name) ?? "file");
	}
	for (const p of Array.isArray(m.pages) ? m.pages : []) {
		if (!p || typeof p !== "object") continue;
		const page = p as Record<string, unknown>;
		consider(page, "page", [page.localPath], str(page.title) ?? "page");
	}
	return {
		schemaVersion,
		course: { name: str(course.name) ?? "", courseCode: str(course.courseCode) },
		exam: { title, slug, dueAt: str(exam.dueAt), pointsPossible: num(exam.pointsPossible) },
		entries,
		skippedAnswerKeys,
	};
}

const OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Canvas stores dueAt as an instant with its own UTC offset. Returns that
 * instant as wall-clock `YYYY-MM-DD HH:MM` in tz, or null when dueAt has no
 * explicit offset (a zoneless time is never guessed) or tz is unknown.
 */
export function dueAtInZone(dueAt: string, tz: string): string | null {
	if (!OFFSET_RE.test(dueAt.trim()) || !isValidTimeZone(tz)) return null;
	const epoch = Date.parse(dueAt);
	if (!Number.isFinite(epoch)) return null;
	const { date, time } = zonedDateTime(epoch, tz);
	return `${date} ${time}`;
}

/**
 * Proposal and confirmation shapes (pure validation).
 *
 * sanitizeProposal normalizes what the proposer model submitted: it keeps
 * evidence only for known sources, clamps weights, and drops malformed
 * dates. parseConfirmation validates the learner's confirmed or edited
 * goal from the confirm screen. Neither guesses missing data: an absent
 * date stays null (undated goal).
 */
import type { ExamItemType, ExamPart, ExamProposal, GoalDeadline, MasteryFormat, ProposedSkill, SourceEvidence, StudySkill } from "./contracts.ts";
import { parseMasteryFormat } from "./mastery.ts";
import { isLocalDate, isLocalTime, isValidTimeZone } from "./time.ts";

const ITEM_TYPES: readonly ExamItemType[] = ["problem", "multiple-choice", "short-answer", "other"];
const MAX_SKILLS = 40;
const MAX_QUOTE = 400;

const text = (v: unknown, max = 500): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function evidenceList(raw: unknown, sources: ReadonlySet<string>): SourceEvidence[] {
	if (!Array.isArray(raw)) return [];
	const out: SourceEvidence[] = [];
	for (const e of raw.slice(0, 8)) {
		if (!e || typeof e !== "object") continue;
		const r = e as Record<string, unknown>;
		const sourceId = text(r.sourceId, 100);
		const quote = text(r.quote, MAX_QUOTE);
		if (!sources.has(sourceId) || !quote) continue;
		const locator = text(r.locator, 80);
		out.push({ sourceId, quote, ...(locator ? { locator } : {}) });
	}
	return out;
}

function part(raw: unknown, sources: ReadonlySet<string>): ExamPart | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const label = text(r.label, 120);
	const points = finite(r.points);
	if (!label || points === null || points < 0) return null;
	const itemCount = finite(r.itemCount);
	return {
		label, points,
		...(itemCount !== null && itemCount > 0 ? { itemCount: Math.round(itemCount) } : {}),
		itemType: ITEM_TYPES.includes(r.itemType as ExamItemType) ? (r.itemType as ExamItemType) : "other",
		evidence: evidenceList(r.evidence, sources),
	};
}

export function sanitizeProposal(raw: unknown, sourceIds: readonly string[]): ExamProposal {
	const sources = new Set(sourceIds);
	const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const d = r.date as Record<string, unknown> | null | undefined;
	const dateValue = d ? text(d.value, 10) : "";
	const time = d ? text(d.time, 5) : "";
	const fmt = (r.format ?? {}) as Record<string, unknown>;
	const parts = (Array.isArray(fmt.parts) ? fmt.parts : []).map((p) => part(p, sources)).filter((p): p is ExamPart => p !== null);
	const keys = new Set<string>();
	const skills: ProposedSkill[] = [];
	for (const s of (Array.isArray(r.skills) ? r.skills : []).slice(0, MAX_SKILLS)) {
		if (!s || typeof s !== "object") continue;
		const sk = s as Record<string, unknown>;
		const name = text(sk.name, 120);
		if (!name) continue;
		let key = text(sk.key, 60).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "") || `skill-${skills.length + 1}`;
		while (keys.has(key)) key = `${key}-${skills.length + 1}`;
		keys.add(key);
		const weight = finite(sk.weight);
		const description = text(sk.description, 400);
		skills.push({
			key, name, ...(description ? { description } : {}),
			weight: weight === null ? 0 : Math.min(100, Math.max(0, weight)),
			partLabels: (Array.isArray(sk.partLabels) ? sk.partLabels : []).map((l) => text(l, 120)).filter(Boolean).slice(0, 6),
			evidence: evidenceList(sk.evidence, sources),
		});
	}
	const course = text(r.course, 120);
	return {
		title: text(r.title, 160) || "Untitled exam",
		...(course ? { course } : {}),
		date: dateValue && isLocalDate(dateValue)
			? { value: dateValue, ...(time && isLocalTime(time) ? { time } : {}), evidence: d ? evidenceList(d.evidence, sources) : [] }
			: null,
		format: { description: text(fmt.description, 600), parts },
		skills,
	};
}

/** The confirm screen's body: the learner's confirmed or edited goal. */
export interface GoalConfirmation {
	mastery?: MasteryFormat;
	proposalKey: string;
	title: string;
	course?: string;
	deadline: GoalDeadline | null;
	/** The learner's zone at confirmation. */
	tz?: string;
	format: { description: string; parts: ExamPart[] };
	skills: Array<Omit<StudySkill, "order" | "id"> & { id?: string }>;
}

export function parseConfirmation(raw: unknown, sourceIds: readonly string[]): GoalConfirmation | { error: string } {
	if (!raw || typeof raw !== "object") return { error: "Invalid goal" };
	const r = raw as Record<string, unknown>;
	const proposalKey = text(r.proposalKey, 128);
	if (!proposalKey) return { error: "Missing proposal" };
	const title = text(r.title, 160);
	if (!title) return { error: "The exam needs a name" };
	let deadline: GoalDeadline | null = null;
	if (r.deadline !== null && r.deadline !== undefined) {
		const d = r.deadline as Record<string, unknown>;
		const date = text(d.date, 10), time = text(d.time, 5), tz = text(d.tz, 64);
		if (!isLocalDate(date)) return { error: "Exam date must be YYYY-MM-DD" };
		if (time && !isLocalTime(time)) return { error: "Exam time must be HH:MM" };
		if (!tz || !isValidTimeZone(tz)) return { error: "Unknown time zone" };
		deadline = { date, ...(time ? { time } : {}), tz };
	}
	const zone = text(r.tz, 64);
	if (zone && !isValidTimeZone(zone)) return { error: "Unknown time zone" };
	const proposal = sanitizeProposal({ format: r.format, skills: r.skills }, sourceIds);
	if (proposal.skills.length === 0) return { error: "Keep at least one skill" };
	// Same filter sanitizeProposal applies, so indexes line up with its output.
	const rawSkills = (Array.isArray(r.skills) ? r.skills : [])
		.filter((s) => s && typeof s === "object" && text((s as Record<string, unknown>).name, 120))
		.slice(0, MAX_SKILLS);
	const course = text(r.course, 120);
	const mastery = r.mastery === undefined ? undefined : parseMasteryFormat(r.mastery);
	if (mastery && "error" in mastery) return mastery;
	return {
		proposalKey, title, ...(course ? { course } : {}), deadline, ...(zone ? { tz: zone } : {}), format: proposal.format, ...(mastery ? { mastery } : {}),
		skills: proposal.skills.map((s, i) => {
			const raw = rawSkills[i] as Record<string, unknown> | undefined;
			const id = text(raw?.id, 60);
			const itemType = raw?.itemType === "multiple-choice" || raw?.itemType === "problem" ? raw.itemType : undefined;
			return { ...(id ? { id } : {}), ...(itemType ? { itemType } : {}), name: s.name, ...(s.description ? { description: s.description } : {}), weight: s.weight, partLabels: s.partLabels, evidence: s.evidence };
		}),
	};
}

/**
 * Scales weights proportionally to total exactly 100, to one decimal. The
 * rounding remainder goes to the largest weight. Returns null when the total
 * is not positive (nothing to scale); negative or non-finite weights count as 0.
 */
export function renormalizeWeights(weights: readonly number[]): number[] | null {
	const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
	const total = w.reduce((n, x) => n + x, 0);
	if (total <= 0) return null;
	const scaled = w.map((x) => Math.round((x / total) * 1000) / 10);
	const drift = Math.round((1000 - scaled.reduce((n, x) => n + Math.round(x * 10), 0))) / 10;
	const biggest = scaled.indexOf(Math.max(...scaled));
	scaled[biggest] = Math.round((scaled[biggest]! + drift) * 10) / 10;
	return scaled;
}

/** True when weights total 100 (within rounding noise). */
export const weightsTotal100 = (weights: readonly number[]): boolean =>
	Math.abs(weights.reduce((n, x) => n + (Number.isFinite(x) ? x : 0), 0) - 100) < 0.05;

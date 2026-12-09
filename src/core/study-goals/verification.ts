/**
 * Skill status from recorded evidence (pure).
 *
 * Verified = a recorded first attempt, outcome solved, unaided (rung null),
 * on a fresh problem, on a later local day than the attempt or teaching
 * block that opened the gap. A later miss reopens the skill, and
 * re-verification again needs a clean solve on a later day than that miss.
 * Distinct attemptIds are distinct problems, so "later day" also guarantees
 * the verifying problem is not the one that taught the gap.
 *
 * Historical (explicitly mapped) evidence counts as an attempt for
 * priority, never toward Verified. Dismissed problems are neither clean
 * solves nor misses.
 */
import type { SkillProgress, SkillStatus, StudyEvidence } from "./contracts.ts";

export function isCleanSolve(e: StudyEvidence): boolean {
	return !e.historical && e.firstAttempt && e.outcome === "solved" && !e.aided;
}

export function isMiss(e: StudyEvidence): boolean {
	if (e.historical || e.outcome === "dismissed") return false;
	return e.outcome === "movedOn" || e.outcome === "surrendered" || e.outcome === "solvedWithHints" || e.aided;
}

function chronological(a: StudyEvidence, b: StudyEvidence): number {
	return a.localDate < b.localDate ? -1 : a.localDate > b.localDate ? 1 : a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : 0;
}

/** @param evidence every evidence row for ONE skill (any order).
 *  @param teachDates logical dates or timestamped teaching blocks.
 *
 *  The anchor is the latest of: the first attempt, every teaching block
 *  (a re-teach moves it), and every miss. Verified needs a clean solve on a
 *  later local day than the anchor. A miss clears verification. Teaching
 *  can move the anchor when a skill still needs verification. */
export function skillProgress(skillId: string, evidence: readonly StudyEvidence[], teachDates: readonly (string | { localDate: string; launchedAt: string })[] = []): SkillProgress {
	const rows = evidence.filter((e) => e.skillId === skillId).sort(chronological);
	const events = [
		...teachDates.map((teach) => typeof teach === "string"
			? { localDate: teach, recordedAt: "", row: undefined }
			: { localDate: teach.localDate, recordedAt: teach.launchedAt, row: undefined }),
		...rows.filter((e) => !e.historical && e.outcome !== "dismissed").map((row) => ({ localDate: row.localDate, recordedAt: row.recordedAt, row })),
	].sort((a, b) => a.localDate.localeCompare(b.localDate) || a.recordedAt.localeCompare(b.recordedAt));
	let anchor: string | null = null;
	let verified = false;
	let everVerified = false;
	for (const event of events) {
		if (!event.row) {
			if (!verified) anchor = event.localDate;
			continue;
		}
		const e = event.row;
		if (anchor === null) anchor = e.localDate; // the first attempt opens the gap
		if (isMiss(e)) {
			verified = false;
			anchor = e.localDate;
			continue;
		}
		if (!e.recheck && isCleanSolve(e) && e.localDate > anchor) {
			verified = true;
			everVerified = true;
		}
	}
	const attempts = rows.filter((e) => e.outcome !== "dismissed").length;
	const status: SkillStatus = verified ? "verified" : everVerified ? "reopened" : attempts > 0 || teachDates.length > 0 ? "learning" : "gap";
	const lastClean = rows.findLast(isCleanSolve);
	return { skillId, status, attempts, lastLocalDate: rows.at(-1)?.localDate ?? null, ...(lastClean ? { lastCleanLocalDate: lastClean.localDate } : {}) };
}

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
 *  @param teachDates logical dates of teaching blocks launched for it. */
export function skillProgress(skillId: string, evidence: readonly StudyEvidence[], teachDates: readonly string[] = []): SkillProgress {
	const rows = evidence.filter((e) => e.skillId === skillId).sort(chronological);
	let anchor: string | null = teachDates.length ? [...teachDates].sort()[0]! : null;
	let verified = false;
	let everVerified = false;
	for (const e of rows) {
		if (e.historical || e.outcome === "dismissed") continue;
		if (anchor === null) anchor = e.localDate; // the first attempt opens the gap
		if (isMiss(e)) {
			verified = false;
			anchor = e.localDate;
			continue;
		}
		if (isCleanSolve(e) && e.localDate > anchor) {
			verified = true;
			everVerified = true;
		}
	}
	const attempts = rows.filter((e) => e.outcome !== "dismissed").length;
	const status: SkillStatus = verified ? "verified" : everVerified ? "reopened" : attempts > 0 || teachDates.length > 0 ? "learning" : "gap";
	return { skillId, status, attempts, lastLocalDate: rows.length ? rows[rows.length - 1]!.localDate : null };
}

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
 * Fresh problems (evidenceVersion 2): a row grants Verified only when it
 * carries a fingerprint that no earlier row for the same goal and skill
 * carried. A repeat, or a v2 row with no fingerprint, never verifies.
 * Legacy rows (no evidenceVersion) keep granting as they did, but only
 * while no v2 row precedes them: a legacy row never counts as the fresh
 * solve after v2 evidence exists.
 *
 * Historical (explicitly mapped) evidence counts as an attempt for
 * priority, never toward Verified. Dismissed problems are neither clean
 * solves nor misses.
 */
import type { SkillProgress, SkillStatus, StudyEvidence } from "./contracts.ts";

/** True when a v2 row's problem was not seen in an earlier row of the same goal and skill. */
function freshFingerprints(rows: readonly StudyEvidence[]): Set<StudyEvidence> {
	const seen = new Set<string>();
	const fresh = new Set<StudyEvidence>();
	for (const e of rows) {
		if (!e.fingerprint) continue;
		const key = `${e.goalId}\u0000${e.skillId}\u0000${e.fingerprint}`;
		if (seen.has(key)) continue;
		seen.add(key);
		fresh.add(e);
	}
	return fresh;
}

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
 *  later local day than the anchor. A miss, or a failed Mastery Exam topic
 *  (examMisses), clears verification. Teaching
 *  can move the anchor when a skill still needs verification. */
export function skillProgress(skillId: string, evidence: readonly StudyEvidence[], teachDates: readonly (string | { localDate: string; launchedAt: string })[] = [], examMisses: readonly { localDate: string; recordedAt: string }[] = []): SkillProgress {
	const rows = evidence.filter((e) => e.skillId === skillId).sort(chronological);
	const events = [
		...examMisses.map((miss) => ({ localDate: miss.localDate, recordedAt: miss.recordedAt, row: undefined, examMiss: true })),
		...teachDates.map((teach) => typeof teach === "string"
			? { localDate: teach, recordedAt: "", row: undefined, examMiss: false }
			: { localDate: teach.localDate, recordedAt: teach.launchedAt, row: undefined, examMiss: false }),
		...rows.filter((e) => !e.historical && e.outcome !== "dismissed").map((row) => ({ localDate: row.localDate, recordedAt: row.recordedAt, row, examMiss: false })),
	].sort((a, b) => a.localDate.localeCompare(b.localDate) || a.recordedAt.localeCompare(b.recordedAt));
	let anchor: string | null = null;
	let anchorMissed = false;
	const fresh = freshFingerprints(rows);
	let sawV2 = false;
	let verified = false;
	let everVerified = false;
	for (const event of events) {
		if (event.examMiss) {
			// A weak Mastery Exam topic counts like a miss.
			verified = false;
			anchor = event.localDate;
			anchorMissed = true;
			continue;
		}
		if (!event.row) {
			if (!verified) {
				anchor = event.localDate;
				anchorMissed = false;
			}
			continue;
		}
		const e = event.row;
		const v2 = (e.evidenceVersion ?? 0) >= 2;
		const priorV2 = sawV2;
		if (v2) sawV2 = true;
		if (anchor === null) anchor = e.localDate; // the first attempt opens the gap
		if (isMiss(e)) {
			verified = false;
			anchor = e.localDate;
			anchorMissed = true;
			continue;
		}
		if (!e.recheck && isCleanSolve(e) && e.localDate > anchor && (v2 ? fresh.has(e) : !priorV2)) {
			verified = true;
			everVerified = true;
		}
	}
	const attempts = rows.filter((e) => e.outcome !== "dismissed").length;
	const status: SkillStatus = verified ? "verified" : everVerified ? "reopened" : attempts > 0 || teachDates.length > 0 || examMisses.length > 0 ? "learning" : "gap";
	const lastClean = rows.findLast(isCleanSolve);
	const cleanSolves = rows.filter(isCleanSolve).length;
	return {
		skillId, status, attempts, lastLocalDate: rows.at(-1)?.localDate ?? null,
		...(lastClean ? { lastCleanLocalDate: lastClean.localDate, cleanSolves } : {}),
		...(anchor ? { anchorLocalDate: anchor, anchorMissed } : {}),
	};
}

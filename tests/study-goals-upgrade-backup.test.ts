/**
 * The schema 1 -> 2 upgrade (problem fingerprints) must leave a readable
 * `before-<date>-v1` copy of goals.json and evidence.json before either file is
 * first rewritten at version 2.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-upgrade-"));
process.env.LH_DATA_DIR = path.join(ROOT, "data");
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { STUDY_GOALS_SCHEMA_VERSION } = await import("../src/core/study-goals/contracts.ts");

const legacyRow: import("../src/core/study-goals/contracts.ts").StudyEvidence = {
	attemptId: "c1:p1", goalId: "g", skillId: "s1", activityType: "practice", firstAttempt: true, aided: false,
	outcome: "solved", localDate: "2026-12-07", tz: "America/Denver", recordedAt: "2026-12-07T17:00:00.000Z",
};
const newRow: typeof legacyRow = { ...legacyRow, attemptId: "c2:p2", evidenceVersion: 2, fingerprint: "abc", skillCheck: "unchecked" };

function beforeCopies(dir: string, file: string): string[] {
	const backups = path.join(dir, ".backups", file);
	return fs.existsSync(backups) ? fs.readdirSync(backups).filter((name) => name.startsWith("before-") && name.endsWith("-v1")) : [];
}

describe("schema 1 -> 2 upgrade backup", () => {
	it("keeps a v1 copy of evidence.json and goals.json before the first v2 write", () => {
		assert.equal(STUDY_GOALS_SCHEMA_VERSION, 2);
		const dir = path.join(ROOT, "profile");
		fs.mkdirSync(dir, { recursive: true });
		const v1Evidence = `${JSON.stringify({ version: 1, evidence: [legacyRow] }, null, "\t")}\n`;
		const v1Goals = `${JSON.stringify({ version: 1, settings: {}, sources: [], goals: [], activities: [], snoozes: [], historical: [] }, null, "\t")}\n`;
		fs.writeFileSync(path.join(dir, "evidence.json"), v1Evidence);
		fs.writeFileSync(path.join(dir, "goals.json"), v1Goals);

		const store = createStudyGoalsStore(dir);
		assert.equal(store.readEvidence().length, 1, "a v1 file still reads");
		assert.equal(store.appendEvidence([newRow]).length, 1);
		store.update((record) => { record.settings.dailyMinutes = 30; });

		assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "evidence.json"), "utf-8")).version, 2);
		assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "goals.json"), "utf-8")).version, 2);
		for (const [file, original] of [["evidence.json", v1Evidence], ["goals.json", v1Goals]] as const) {
			const copies = beforeCopies(dir, file);
			assert.equal(copies.length, 1, `${file} has one before-*-v1 copy`);
			assert.equal(fs.readFileSync(path.join(dir, ".backups", file, copies[0]!), "utf-8"), original, `${file} copy is the exact v1 text`);
		}
	});

	it("does not make another upgrade copy once the files are at version 2", () => {
		const dir = path.join(ROOT, "profile");
		const store = createStudyGoalsStore(dir);
		store.appendEvidence([{ ...newRow, attemptId: "c3:p3" }]);
		store.update((record) => { record.settings.dailyMinutes = 35; });
		assert.equal(beforeCopies(dir, "evidence.json").length, 1);
		assert.equal(beforeCopies(dir, "goals.json").length, 1);
	});
});

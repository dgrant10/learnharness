/** The "typical student" comparison: an estimate, shown as a grey tick and
 *  only put into words when the learner is ahead of it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MasteryResults } from "../components/study-mastery.tsx";
import { ReadinessMeter, ReadinessRing } from "../components/study-readiness.tsx";
import { TYPICAL_STUDENT, typicalStudentPct } from "../src/core/study-goals/index.ts";
import type { Readiness, StudyGoal } from "../src/core/study-goals/index.ts";

const readiness = (readyPct: number, expectedPct: number | null): Readiness => ({
	readyPct, inProgressPct: 0, expectedPct, status: null, needTopics: 0, daysLeft: expectedPct === null ? null : 3, past: false,
	know: [], shaky: [], notStarted: [],
});
const meter = (readyPct: number, expectedPct: number | null) => renderToStaticMarkup(createElement(ReadinessMeter, { goalId: "g", readiness: readiness(readyPct, expectedPct) }));

describe("typicalStudentPct", () => {
	it("is linear pace minus the cramming discount, held between 40 and 70", () => {
		assert.deepEqual([0, 45, 60, 75, 85, 100].map(typicalStudentPct), [40, 40, 50, 65, 70, 70]);
	});

	it("has no estimate without a pace (undated or past exams)", () => {
		assert.equal(typicalStudentPct(null), null);
	});

	it("keeps its numbers in one constant", () => {
		assert.deepEqual(TYPICAL_STUDENT, { cramDiscount: 10, floorPct: 40, capPct: 70, classAveragePct: 70 });
	});
});

describe("goal card", () => {
	it("ahead: grey tick, an estimate caption with (i), and a green note", () => {
		const html = meter(80, 60);
		assert.match(html, /data-testid="typical-tick"/);
		assert.match(html, /typical student \(estimate\)/);
		assert.match(html, /aria-label="About this estimate: [^"]*not measured/);
		assert.match(html, /text-success[^>]*>ahead of a typical student/);
	});

	it("behind or level: keeps the tick and says nothing about it", () => {
		for (const ready of [10, 50]) {
			const html = meter(ready, 60);
			assert.match(html, /data-testid="typical-tick"/);
			assert.doesNotMatch(html, /ahead of|behind a typical/);
		}
	});

	it("undated: no tick and no caption", () => {
		assert.doesNotMatch(meter(80, null), /typical/);
	});
});

describe("chat header ring", () => {
	it("carries the words in its hover text only", () => {
		const html = renderToStaticMarkup(createElement(ReadinessRing, { readiness: readiness(80, 60), typical: true }));
		assert.match(html, /title="[^"]*grey tick: typical student \(estimate\)/);
		assert.match(html, /data-testid="typical-tick"/);
		assert.doesNotMatch(html, />[^<]*typical student/);
	});

	it("goal-list rings have no tick", () => {
		assert.doesNotMatch(renderToStaticMarkup(createElement(ReadinessRing, { readiness: readiness(80, 60) })), /typical/);
	});
});

describe("Mastery Exam results", () => {
	const goal = { skills: [] } as unknown as StudyGoal;
	const results = (score: number) => renderToStaticMarkup(createElement(MasteryResults, {
		goal, readiness: readiness(100, null), score, outcome: { passed: score >= 0.8, topics: [], beforeReady: false, localDate: "2026-12-13" },
	}));

	it("compares a higher score with the class-average estimate", () => {
		const html = results(0.87);
		assert.match(html, /You: 87% · typical student: ~70%/);
		assert.match(html, /estimate/);
		assert.match(html, /aria-label="About this estimate: [^"]*class average/);
	});

	it("says nothing at or under the estimate", () => {
		for (const score of [0.54, 0.7, 0.704]) assert.doesNotMatch(results(score), /typical/);
	});
});

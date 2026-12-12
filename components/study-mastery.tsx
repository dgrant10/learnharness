"use client";

/**
 * The Mastery Exam card and its results screen, the badge on a passed goal,
 * and the one quiet note when a medal, badge or streak is newly earned.
 */
import { useEffect, useState } from "react";
import { LockIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExamQuestions, ExamTimer, type TimedExam } from "@/components/study-exam";
import { EstimateInfo } from "@/components/study-readiness";
import { MASTERY, TYPICAL_STUDENT, type MasteryOutcome, type MasterySummary, type Readiness, type StudyGoal, type TopicMedal } from "@/src/core";

export const MEDALS: Record<TopicMedal, { icon: string; label: string }> = {
	bronze: { icon: "🥉", label: "Practiced" },
	silver: { icon: "🥈", label: "Verified" },
	gold: { icon: "🥇", label: "Verified and passed in a Mastery Exam" },
};

const percent = (score: number) => `${Math.round(score * 100)}%`;
const day = (localDate: string) => new Date(`${localDate}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function MasteredBadge({ mastered }: { mastered: NonNullable<MasterySummary["mastered"]> }) {
	return (
		<p className="mt-1 inline-flex items-center rounded-full border border-success/50 px-2 py-0.5 text-xs font-medium text-success" data-testid="study-mastered">
			🏆 Mastered — {day(mastered.localDate)}, {percent(mastered.score)}
		</p>
	);
}

/** Every topic must be Verified for a retake; failed ones need a clean solve on a later day. */
function RetakeSteps({ goal, readiness }: { goal: StudyGoal; readiness: Readiness }) {
	const left = [...readiness.shaky, ...readiness.notStarted];
	if (!left.length) return <p className="mt-2 text-sm">The retake is unlocked, with new questions.</p>;
	const hint = (skillId: string) => readiness.shaky.find((topic) => topic.skillId === skillId)?.hint ?? "learn it, then solve it cleanly on a later day";
	return (
		<div className="mt-2 text-sm" data-testid="study-retake-steps">
			<p className="font-medium">{left.length} {left.length === 1 ? "step" : "steps"} until the retake</p>
			<ul className="mt-1 list-disc pl-5">
				{left.map((topic) => <li key={topic.skillId}>Re-verify {goal.skills.find((skill) => skill.id === topic.skillId)?.name ?? topic.name}: {hint(topic.skillId)}</li>)}
			</ul>
		</div>
	);
}

const AVERAGE_BASIS = `An estimate, not measured data: about ${TYPICAL_STUDENT.classAveragePct}% is a common class average on college finals.`;

export function MasteryResults({ goal, readiness, score, outcome }: { goal: StudyGoal; readiness: Readiness; score: number; outcome: MasteryOutcome }) {
	return (
		<div className="mt-3 rounded-md border p-3" data-testid="study-mastery-results">
			<p className="text-lg font-medium">{outcome.passed ? `🏆 Mastered — ${day(outcome.localDate)}, ${percent(score)}` : `Not yet: ${percent(score)}`}</p>
			{outcome.beforeReady && <p className="text-xs text-muted-foreground">taken before Ready</p>}
			{Math.round(score * 100) > TYPICAL_STUDENT.classAveragePct && <p className="text-sm text-success" data-testid="study-typical-score">
				You: {percent(score)} · typical student: ~{TYPICAL_STUDENT.classAveragePct}% <span className="text-xs text-muted-foreground">(estimate)</span><EstimateInfo basis={AVERAGE_BASIS} />
			</p>}
			{!outcome.passed && <p className="text-sm text-muted-foreground">A pass needs {percent(MASTERY.passScore)} overall and {percent(MASTERY.topicScore)} in every topic.</p>}
			<ul className="mt-2 text-sm" aria-label="Score by topic">
				{outcome.topics.map((topic) => (
					<li key={topic.skillId} className="flex items-center gap-2 py-0.5">
						<span className="min-w-0 flex-1 truncate">{goal.skills.find((skill) => skill.id === topic.skillId)?.name ?? topic.skillId}</span>
						<span className={topic.score >= MASTERY.topicScore ? "text-success" : "font-medium text-warning"}>
							{percent(topic.score)}{topic.score >= MASTERY.topicScore ? "" : " · fix"}
						</span>
					</li>
				))}
			</ul>
			{!outcome.passed && <RetakeSteps goal={goal} readiness={readiness} />}
		</div>
	);
}

export function MasteryPanel({ goal, summary, readiness, exam }: { goal: StudyGoal; summary: MasterySummary; readiness: Readiness; exam: TimedExam }) {
	const { view, pending, answering } = exam;
	const live = !readiness.past && !goal.scopeNeedsConfirmation;
	const preparing = pending && !view;
	const result = view?.result;
	return (
		<section aria-label="Mastery Exam" className="mt-4 rounded-lg border p-3" data-testid="study-mastery">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-medium">Mastery Exam</h3>
				<p className="text-xs text-muted-foreground">{summary.questions} questions · {summary.minutes} min · pass {percent(MASTERY.passScore)}, {percent(MASTERY.topicScore)} per topic</p>
			</div>
			{!answering && <div className="mt-2 flex flex-wrap items-center gap-3">
				{summary.inProgress ? (
					<Button size="sm" disabled={pending} onClick={() => exam.start()}>{pending ? "Preparing…" : "Resume Mastery Exam"}</Button>
				) : summary.mastered || !live ? null : summary.unlocked ? (
					<Button size="sm" disabled={pending} onClick={() => exam.start()} data-testid="study-mastery-take">{preparing ? "Preparing…" : "🏆 Take Mastery Exam"}</Button>
				) : (
					<>
						<span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockIcon className="size-3.5" aria-label="Locked" /> Unlocks when every topic is Verified.</span>
						<button type="button" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50" disabled={pending} onClick={() => exam.start({ anyway: true })}>{pending ? "Preparing…" : "I want this anyway"}</button>
					</>
				)}
				{summary.last && !result && <Button variant="ghost" size="sm" disabled={pending} onClick={() => exam.start({ review: true })}>See results</Button>}
				{result && <Button variant="ghost" size="sm" onClick={exam.close}>Close results</Button>}
			</div>}
			{!view && summary.last && !summary.last.passed && !summary.mastered && <>
				<p className="mt-2 text-sm">Last exam: {percent(summary.last.score)}, not yet a pass.</p>
				<RetakeSteps goal={goal} readiness={readiness} />
			</>}
			{result?.mastery && <MasteryResults goal={goal} readiness={readiness} score={result.score} outcome={result.mastery} />}
			<ExamTimer exam={exam} />
			{result ? <details className="mt-3 text-sm"><summary>Questions and feedback</summary><ExamQuestions exam={exam} submitLabel="Submit Mastery Exam" /></details>
				: <ExamQuestions exam={exam} submitLabel="Submit Mastery Exam" />}
			{exam.error && <p role="alert" className="mt-2 text-sm text-destructive">{exam.error}</p>}
		</section>
	);
}

const SEEN_KEY = "lh.achievements.seen";

export interface Earned {
	key: string;
	text: string;
}

/** One inline note for newly earned achievements. A pass is celebrated on its results screen. */
export function AchievementNote({ earned }: { earned: Earned[] }) {
	const [fresh, setFresh] = useState<Earned[]>([]);
	const signature = earned.map((item) => item.key).join("|");
	useEffect(() => {
		try {
			const stored = localStorage.getItem(SEEN_KEY);
			// The first visit has nothing to celebrate: remember what is already there.
			if (stored === null) return localStorage.setItem(SEEN_KEY, JSON.stringify(earned.map((item) => item.key)));
			// A streak that has moved on or reset is forgotten, so reaching it again counts.
			const keys = new Set(earned.map((item) => item.key));
			const kept = (JSON.parse(stored) as string[]).filter((key) => !key.startsWith("streak:") || keys.has(key));
			localStorage.setItem(SEEN_KEY, JSON.stringify(kept));
			const seen = new Set(kept);
			setFresh(earned.filter((item) => !seen.has(item.key)));
		} catch { /* without storage there is simply no note */ }
		// `signature` stands for `earned`, which is rebuilt on every render.
	}, [signature]);
	if (!fresh.length) return null;
	const dismiss = () => {
		try {
			const seen = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[];
			localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...seen, ...fresh.map((item) => item.key)])]));
		} catch { /* it comes back next visit */ }
		setFresh([]);
	};
	return (
		<div role="status" className="flex items-start gap-3 rounded-lg border border-success/50 px-3 py-2 text-sm" data-testid="study-achievement">
			<ul className="min-w-0 flex-1">{fresh.map((item) => <li key={item.key}>{item.text}</li>)}</ul>
			<Button variant="ghost" size="icon" aria-label="Dismiss" onClick={dismiss}><XIcon className="size-4" /></Button>
		</div>
	);
}

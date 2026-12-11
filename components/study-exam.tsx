"use client";

/** The timed exam screen shared by the practice exam and the Mastery Exam:
 *  countdown, questions, submit at zero, and per-question verdicts. */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { RehearsalView } from "@/src/core";

/** Typed answers survive a reload, so the countdown cannot submit a filled-in exam as blank. */
const answersKey = (id: string) => `lh.rehearsal.${id}`;
function savedAnswers(id: string): Record<string, string> {
	try { return JSON.parse(localStorage.getItem(answersKey(id)) ?? "{}") as Record<string, string>; } catch { return {}; }
}

export function useTimedExam(url: string, goalId: string, onRefresh: () => Promise<void>) {
	const [view, setView] = useState<RehearsalView>();
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const [endsAt, setEndsAt] = useState<number>();
	const [secondsLeft, setSecondsLeft] = useState<number>();

	async function request(body: Record<string, unknown>) {
		setError(undefined);
		setPending(true);
		try {
			const response = await fetch(url, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ goalId, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ...body }),
			});
			const next = (await response.json().catch(() => null)) as (RehearsalView & { error?: string }) | null;
			if (!response.ok) throw new Error(next?.error ?? `Request failed (${response.status})`);
			if (!next) return;
			if (next.id !== view?.id) setAnswers(savedAnswers(next.id));
			setEndsAt(next.secondsLeft === undefined ? undefined : Date.now() + next.secondsLeft * 1000);
			setSecondsLeft(next.secondsLeft);
			setView(next);
			await onRefresh();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setPending(false);
		}
	}
	const answering = !!view && !view.result;
	const submit = () => request({ id: view?.id, answers });
	// The countdown calls the latest submit, which holds the latest answers.
	const submitRef = useRef(submit);
	submitRef.current = submit;
	useEffect(() => {
		if (!answering || endsAt === undefined) return;
		let timer: ReturnType<typeof setInterval> | undefined;
		const tick = () => {
			const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
			setSecondsLeft(left);
			if (left > 0) return;
			clearInterval(timer);
			void submitRef.current();
		};
		timer = setInterval(tick, 1000);
		tick();
		return () => clearInterval(timer);
	}, [answering, endsAt]);
	useEffect(() => {
		if (!view || view.result) return;
		try { localStorage.setItem(answersKey(view.id), JSON.stringify(answers)); } catch { /* answers then live only on this screen */ }
	}, [view, answers]);

	return {
		view, answers, setAnswers, pending, error, secondsLeft, answering, submit,
		start: (extra: Record<string, unknown> = {}) => void request(extra),
		close: () => setView(undefined),
	};
}

export type TimedExam = ReturnType<typeof useTimedExam>;

export function ExamTimer({ exam }: { exam: TimedExam }) {
	const { answering, secondsLeft } = exam;
	if (!answering || secondsLeft === undefined) return null;
	return (
		<p role="timer" className="sticky top-0 z-20 mt-3 rounded-md border bg-card px-3 py-1.5 text-sm font-medium" data-testid="study-exam-timer">
			{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")} left · submits at zero, blanks count wrong
		</p>
	);
}

export function ExamQuestions({ exam, submitLabel }: { exam: TimedExam; submitLabel: string }) {
	const { view, answers, setAnswers, pending, secondsLeft, answering } = exam;
	if (!view) return null;
	return (
		<>
			<ol className="mt-3 list-decimal space-y-4 pl-5 text-sm">
				{view.items.map((item) => {
					const verdict = view.result?.verdicts.find((row) => row.itemId === item.id);
					const partial = verdict?.credit !== undefined && verdict.credit > 0 && verdict.credit < 1;
					return <li key={item.id}>
						<fieldset disabled={pending || !!view.result}>
							<legend className="font-medium whitespace-pre-wrap">{item.question}</legend>
							{item.kind === "multiple-choice" ? item.choices.map((choice, index) => (
								<label key={index} className="mt-1 flex items-start gap-2">
									<input className="mt-1" type="radio" name={`${view.id}-${item.id}`} checked={answers[item.id] === String(index)}
										onChange={() => setAnswers((prev) => ({ ...prev, [item.id]: String(index) }))} />
									<span>{choice}</span>
								</label>
							)) : (
								<textarea className="mt-1 w-full rounded-md border p-2" aria-label="Show your work" rows={4}
									value={answers[item.id] ?? ""} onChange={(event) => setAnswers((prev) => ({ ...prev, [item.id]: event.target.value }))} />
							)}
						</fieldset>
						{verdict && <>
							<p className="mt-1 whitespace-pre-wrap">
								<strong>{partial ? `Partial credit: ${Math.round(verdict.credit! * 100)}%.` : verdict.correct ? "Correct." : "Incorrect."}</strong> {verdict.solution}
							</p>
							{verdict.feedback && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">Feedback: {verdict.feedback}</p>}
						</>}
					</li>;
				})}
			</ol>
			{answering && <Button className="mt-4" size="sm" disabled={pending || (secondsLeft !== 0 && !view.items.every((item) => answers[item.id]?.trim()))} onClick={() => void exam.submit()}>
				{pending ? "Grading…" : submitLabel}
			</Button>}
		</>
	);
}

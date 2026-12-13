"use client";

/**
 * Take (or review) one imported practice exam, one question at a time.
 * Answers save to the server as you go, so quitting loses nothing; the
 * countdown is a soft limit (it never submits for you). Grading and the
 * effect on the Study Goal happen on the server (submitPracticeExam).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, ArrowRightIcon, FlagIcon, TableIcon, XIcon } from "lucide-react";
import type { PracticeAnswer, PracticeAnswers, PracticeAttempt, PublicExam, PublicItem } from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ExamData {
	goal: { id: string; title: string; skills: { id: string; name: string }[] };
	exam: PublicExam;
	draft?: { answers: PracticeAnswers; flagged: string[]; at: number; startedAt: string };
	elapsedSeconds?: number;
	attempts: PracticeAttempt[];
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, init);
	const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
	if (!response.ok || !body) throw new Error(body?.error ?? `Request failed (${response.status})`);
	return body;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const clock = (seconds: number) => {
	const s = Math.abs(Math.round(seconds));
	const h = Math.floor(s / 3600);
	return `${h ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const hasAnswer = (value: PracticeAnswer | undefined) => value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0) && !(typeof value === "string" && !value.trim());
const pct = (earned: number, total: number) => (total > 0 ? Math.round((earned / total) * 100) : 0);
const typing = (event: KeyboardEvent) => {
	const el = event.target as HTMLElement | null;
	return !!el && (el.tagName === "INPUT" && (el as HTMLInputElement).type !== "radio" && (el as HTMLInputElement).type !== "checkbox" || el.tagName === "TEXTAREA");
};

export function PracticeExamScreen({ goalId, examId }: { goalId: string; examId: string }) {
	const [data, setData] = useState<ExamData>();
	const [error, setError] = useState<string>();
	const [attemptId, setAttemptId] = useState<string | null>();
	const [result, setResult] = useState<PracticeAttempt>();
	const base = `/api/study-goals/practice-exams/${encodeURIComponent(goalId)}/${encodeURIComponent(examId)}`;

	useEffect(() => {
		const review = new URLSearchParams(window.location.search).get("attempt");
		setAttemptId(review);
		void call<ExamData>(review ? base : `${base}?start=1`).then(setData, (err) => setError(err instanceof Error ? err.message : String(err)));
	}, [base]);

	const review = attemptId ? data?.attempts.find((a) => a.id === attemptId) : undefined;
	const shown = result ?? review;
	return (
		<div className="flex h-dvh min-w-0 flex-col">
			<TopBar>
				<Button asChild variant="ghost" size="sm"><Link href="/study-goals"><ArrowLeftIcon className="size-4" /> Study goals</Link></Button>
				<h1 className="min-w-0 truncate font-title text-2xl tracking-tight">{data?.exam.title ?? "Practice exam"}</h1>
			</TopBar>
			{error && <p role="alert" className="m-5 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{error}</p>}
			{!data && !error && <p role="status" className="m-5 text-sm text-muted-foreground">Loading…</p>}
			{data && (shown
				? <ExamResult data={data} attempt={shown} latest={result !== undefined} />
				: attemptId ? <p role="alert" className="m-5 text-sm text-destructive">That attempt was not found.</p>
					: <TakeExam data={data} base={base} onSubmitted={(attempt, attempts) => { setResult(attempt); setData({ ...data, attempts, draft: undefined }); }} />)}
		</div>
	);
}

// ─── Taking ─────────────────────────────────────────────────────────────────

function itemLabels(items: PublicItem[]): string[] {
	const total = new Map<string, number>();
	for (const item of items) total.set(item.number, (total.get(item.number) ?? 0) + 1);
	const seen = new Map<string, number>();
	return items.map((item) => {
		if ((total.get(item.number) ?? 0) < 2) return item.number;
		const part = (seen.get(item.number) ?? 0) + 1;
		seen.set(item.number, part);
		return `${item.number}${String.fromCharCode(96 + part)}`;
	});
}

function TakeExam({ data, base, onSubmitted }: { data: ExamData; base: string; onSubmitted: (attempt: PracticeAttempt, attempts: PracticeAttempt[]) => void }) {
	const { exam } = data;
	const labels = useMemo(() => itemLabels(exam.items), [exam.items]);
	const [answers, setAnswers] = useState<PracticeAnswers>(data.draft?.answers ?? {});
	const [flagged, setFlagged] = useState<string[]>(data.draft?.flagged ?? []);
	const [at, setAt] = useState(Math.min(data.draft?.at ?? 0, exam.items.length - 1));
	const [showRef, setShowRef] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const [saved, setSaved] = useState<"saved" | "saving" | "failed">("saved");
	const startedLocal = useRef(Date.now() - (data.elapsedSeconds ?? 0) * 1000);
	const [elapsed, setElapsed] = useState(data.elapsedSeconds ?? 0);
	const dirty = useRef(false);
	const item = exam.items[at]!;
	const limit = exam.timeLimitMinutes ? exam.timeLimitMinutes * 60 : undefined;

	useEffect(() => {
		const timer = setInterval(() => setElapsed(Math.round((Date.now() - startedLocal.current) / 1000)), 1000);
		return () => clearInterval(timer);
	}, []);

	// Save a moment after each change; the server keeps the draft (and the clock) for a later resume.
	const latest = useRef({ answers, flagged, at });
	latest.current = { answers, flagged, at };
	const save = useCallback(async () => {
		if (!dirty.current) return;
		dirty.current = false;
		setSaved("saving");
		try {
			await call(base, json("PUT", latest.current));
			setSaved("saved");
		} catch {
			dirty.current = true;
			setSaved("failed");
		}
	}, [base]);
	useEffect(() => {
		dirty.current = true;
		setSaved("saving");
		const timer = setTimeout(() => void save(), 500);
		return () => clearTimeout(timer);
	}, [answers, flagged, at, save]);
	useEffect(() => {
		const flush = () => { if (document.visibilityState === "hidden") void save(); };
		document.addEventListener("visibilitychange", flush);
		return () => document.removeEventListener("visibilitychange", flush);
	}, [save]);

	const setAnswer = (value: PracticeAnswer) => setAnswers((prev) => ({ ...prev, [item.id]: value }));
	const toggleFlag = () => setFlagged((prev) => (prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]));
	const go = useCallback((next: number) => { setAt(Math.max(0, Math.min(exam.items.length - 1, next))); setConfirming(false); }, [exam.items.length]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (typing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
			if (event.key === "Escape") setShowRef(false);
			else if (event.key === "ArrowRight") go(at + 1);
			else if (event.key === "ArrowLeft") go(at - 1);
			else if (event.key.toLowerCase() === "f") toggleFlag();
			else if (item.type === "multiple_choice" || item.type === "select_all") {
				const option = item.options?.find((o) => o.key.toLowerCase() === event.key.toLowerCase());
				if (!option) return;
				if (item.type === "multiple_choice") setAnswer(option.key);
				else setAnswers((prev) => {
					const current = Array.isArray(prev[item.id]) ? (prev[item.id] as string[]) : [];
					return { ...prev, [item.id]: current.includes(option.key) ? current.filter((k) => k !== option.key) : [...current, option.key] };
				});
			} else if (item.type === "true_false" && (event.key.toLowerCase() === "t" || event.key.toLowerCase() === "y")) setAnswer(true);
			else if (item.type === "true_false" && event.key.toLowerCase() === "n") setAnswer(false);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const unanswered = exam.items.flatMap((it, i) => (hasAnswer(answers[it.id]) ? [] : [i]));
	const flaggedIdx = exam.items.flatMap((it, i) => (flagged.includes(it.id) ? [i] : []));
	async function submit() {
		setPending(true);
		setError(undefined);
		try {
			const res = await call<{ attempt: PracticeAttempt; attempts: PracticeAttempt[] }>(base, json("POST", { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, answers, flagged }));
			onSubmitted(res.attempt, res.attempts);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setPending(false);
		}
	}
	async function discard() {
		await call(base, { method: "DELETE" }).catch(() => undefined);
		window.location.href = "/study-goals";
	}

	const remaining = limit === undefined ? undefined : limit - elapsed;
	const section = exam.sections[item.section]?.title;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-5 py-2 text-sm">
				{remaining !== undefined && (
					<span role="timer" data-testid="practice-timer" className={cn("font-medium tabular-nums", remaining < 0 ? "text-destructive" : remaining < 300 && "text-warning")}>
						{remaining >= 0 ? `${clock(remaining)} left` : `${clock(remaining)} over the time limit`}
					</span>
				)}
				<span className="text-muted-foreground">{exam.items.length - unanswered.length}/{exam.items.length} answered{flaggedIdx.length ? ` · ${flaggedIdx.length} flagged` : ""}</span>
				<span className="text-xs text-muted-foreground" aria-live="polite">{saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Not saved. Retrying on the next change"}</span>
				<div className="flex-1" />
				{exam.referenceTables.length > 0 && <Button size="sm" variant="outline" onClick={() => setShowRef((v) => !v)} data-testid="practice-reference"><TableIcon className="size-4" /> Reference</Button>}
				<Button size="sm" onClick={() => setConfirming(true)} data-testid="practice-submit">Submit exam</Button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-6">
					{confirming && (
						<div role="alertdialog" aria-label="Submit exam" className="rounded-md border border-warning/50 p-3 text-sm" data-testid="practice-confirm">
							<p>{unanswered.length ? `${unanswered.length} unanswered (they score 0).` : "Every question is answered."}{flaggedIdx.length ? ` ${flaggedIdx.length} flagged for review.` : ""}</p>
							{(unanswered.length > 0 || flaggedIdx.length > 0) && (
								<p className="mt-1 flex flex-wrap gap-1">
									{[...new Set([...unanswered, ...flaggedIdx])].sort((a, b) => a - b).map((i) => (
										<button key={i} type="button" className="rounded border px-1.5 text-xs underline" onClick={() => go(i)}>{labels[i]}</button>
									))}
								</p>
							)}
							<div className="mt-2 flex gap-2">
								<Button size="sm" disabled={pending} onClick={() => void submit()} data-testid="practice-submit-confirm">{pending ? "Grading…" : "Submit and grade"}</Button>
								<Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Keep going</Button>
							</div>
							{error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
						</div>
					)}
					<div className="flex items-baseline gap-3 text-sm text-muted-foreground">
						<span className="font-medium text-foreground">Question {labels[at]}</span>
						<span>{at + 1} of {exam.items.length} · {Math.round(item.points * 100) / 100} pts{section ? ` · ${section}` : ""}</span>
					</div>
					<p className="whitespace-pre-wrap text-base leading-relaxed" data-testid="practice-prompt">{item.prompt}</p>
					<AnswerInput key={item.id} item={item} value={answers[item.id]} onChange={setAnswer} />
					<div className="flex items-center gap-2">
						<Button size="sm" variant="outline" disabled={at === 0} onClick={() => go(at - 1)}><ArrowLeftIcon className="size-4" /> Back</Button>
						<Button size="sm" variant="outline" disabled={at === exam.items.length - 1} onClick={() => go(at + 1)} data-testid="practice-next">Next <ArrowRightIcon className="size-4" /></Button>
						<Button size="sm" variant={flagged.includes(item.id) ? "secondary" : "ghost"} onClick={toggleFlag} data-testid="practice-flag"><FlagIcon className="size-4" /> {flagged.includes(item.id) ? "Flagged" : "Flag for review"}</Button>
					</div>
					<nav aria-label="Questions" className="flex flex-wrap gap-1.5 pt-2">
						{exam.items.map((it, i) => (
							<button key={it.id} type="button" onClick={() => go(i)} aria-label={`Question ${labels[i]}${flagged.includes(it.id) ? ", flagged" : ""}${hasAnswer(answers[it.id]) ? ", answered" : ""}`} aria-current={i === at ? "step" : undefined}
								className={cn("relative h-8 min-w-8 rounded-md border px-1.5 text-xs tabular-nums", hasAnswer(answers[it.id]) && "bg-primary/10", i === at && "border-primary ring-2 ring-primary/40", flagged.includes(it.id) && "border-warning")}>
								{labels[i]}{flagged.includes(it.id) && <FlagIcon className="absolute -right-1 -top-1 size-3 text-warning" />}
							</button>
						))}
					</nav>
					<p className="text-xs text-muted-foreground">Keys: ←/→ move, F flags, A–D pick an option. The clock is a soft limit; nothing submits itself.</p>
					<button type="button" className="self-start text-xs text-muted-foreground underline underline-offset-2" onClick={() => void discard()}>Abandon this attempt</button>
				</div>
			</div>
			{showRef && <ReferenceOverlay tables={exam.referenceTables} onClose={() => setShowRef(false)} />}
		</div>
	);
}

function AnswerInput({ item, value, onChange }: { item: PublicItem; value: PracticeAnswer | undefined; onChange: (value: PracticeAnswer) => void }) {
	if (item.type === "multiple_choice" || item.type === "select_all") {
		const picked = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
		const multi = item.type === "select_all";
		return (
			<fieldset className="space-y-1.5">
				<legend className="sr-only">{multi ? "Select all that apply" : "Choose one"}</legend>
				{multi && <p className="text-xs text-muted-foreground">Select all that apply (all-or-nothing).</p>}
				{item.options?.map((option) => (
					<label key={option.key} className={cn("flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm hover:bg-accent/50", picked.includes(option.key) && "border-primary bg-primary/5")}>
						<input className="mt-1" type={multi ? "checkbox" : "radio"} name={item.id} checked={picked.includes(option.key)}
							onChange={() => onChange(multi ? (picked.includes(option.key) ? picked.filter((k) => k !== option.key) : [...picked, option.key]) : option.key)} />
						<span><span className="mr-1 font-medium uppercase">{option.key}.</span> {option.text}</span>
					</label>
				))}
			</fieldset>
		);
	}
	if (item.type === "true_false") {
		return (
			<div role="radiogroup" aria-label="True or false" className="flex gap-2">
				{[true, false].map((v) => (
					<Button key={String(v)} role="radio" aria-checked={value === v} variant={value === v ? "default" : "outline"} onClick={() => onChange(v)}>{v ? "True" : "False"}</Button>
				))}
			</div>
		);
	}
	return (
		<label className="flex max-w-sm items-center gap-2 text-sm">
			<span className="sr-only">Your answer</span>
			<input className="h-9 w-full rounded-md border bg-background px-3" inputMode={item.type === "numeric" ? "decimal" : "text"} autoComplete="off" autoFocus
				placeholder={item.type === "numeric" ? "Number" : "Your answer"} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />
			{item.type === "numeric" && item.unit && <span className="text-muted-foreground">{item.unit}</span>}
		</label>
	);
}

function ReferenceOverlay({ tables, onClose }: { tables: PublicExam["referenceTables"]; onClose: () => void }) {
	return (
		<div role="dialog" aria-label="Reference tables" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-background/80 p-4 backdrop-blur-sm" onClick={onClose}>
			<div className="w-full max-w-3xl rounded-xl border bg-card p-4 shadow-lg" onClick={(event) => event.stopPropagation()}>
				<div className="flex items-center justify-between">
					<h2 className="text-sm font-medium">Reference</h2>
					<Button size="icon-sm" variant="ghost" aria-label="Close reference" onClick={onClose}><XIcon className="size-4" /></Button>
				</div>
				{tables.map((table) => (
					<div key={table.id} className="mt-3 overflow-x-auto">
						<p className="mb-1 text-sm font-medium">{table.title}</p>
						<table className="w-full border-collapse text-sm tabular-nums">
							<thead><tr>{table.columns.map((c) => <th key={c} className="border-b px-2 py-1 text-left font-medium">{c}</th>)}</tr></thead>
							<tbody>{table.rows.map((row, i) => <tr key={i} className="odd:bg-muted/30">{row.map((cell, j) => <td key={j} className="px-2 py-1">{cell}</td>)}</tr>)}</tbody>
						</table>
					</div>
				))}
			</div>
		</div>
	);
}

// ─── Results ────────────────────────────────────────────────────────────────

function ExamResult({ data, attempt, latest }: { data: ExamData; attempt: PracticeAttempt; latest: boolean }) {
	const { grade } = attempt;
	const skillName = (id: string) => data.goal.skills.find((s) => s.id === id)?.name ?? id;
	const missed = grade.items.filter((i) => !i.correct);
	const round1 = (n: number) => Math.round(n * 10) / 10;
	const retake = () => { window.location.href = window.location.pathname; };
	return (
		<div className="min-h-0 flex-1 overflow-y-auto">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6" data-testid="practice-result">
				<div>
					<p className="font-title text-5xl tracking-tight" data-testid="practice-score">{round1(grade.earned)} <span className="text-2xl text-muted-foreground">/ {grade.total}</span></p>
					<p className="mt-1 text-sm text-muted-foreground">
						{pct(grade.earned, grade.total)}% · {grade.items.filter((i) => i.correct).length} of {grade.items.length} correct · {Math.round(attempt.seconds / 60)} min · {new Date(attempt.submittedAt).toLocaleString()}
					</p>
					<div className="mt-3 flex flex-wrap gap-2">
						<Button asChild size="sm"><Link href="/study-goals">Back to Study goals</Link></Button>
						<Button size="sm" variant="outline" onClick={retake}>Retake</Button>
					</div>
					{data.attempts.length > 1 && (
						<details className="mt-3 text-sm"><summary className="cursor-pointer text-muted-foreground">History ({data.attempts.length})</summary>
							<ul className="mt-1 space-y-0.5">{[...data.attempts].reverse().map((a) => (
								<li key={a.id}><a className={cn("underline underline-offset-2", a.id === attempt.id && "font-medium")} href={`?attempt=${encodeURIComponent(a.id)}`}>{new Date(a.submittedAt).toLocaleString()} · {round1(a.grade.earned)}/{a.grade.total} ({pct(a.grade.earned, a.grade.total)}%)</a></li>
							))}</ul>
						</details>
					)}
				</div>

				<section aria-label="Effect on your Study Goal" data-testid="practice-effects">
					<h2 className="text-sm font-medium">{latest ? "What this did to" : "What this did to"} {data.goal.title}</h2>
					<p className="text-xs text-muted-foreground">70% or more of a topic's points counts as one clean solve. Under 70% counts as a miss, and that topic is moved to the front of what to study next. A topic still needs a clean solve on a later day to become Known.</p>
					<ul className="mt-2 divide-y rounded-md border text-sm">
						{[...grade.skills].sort((a, b) => a.earned / a.points - b.earned / b.points).map((s) => {
							const effect = attempt.effects.find((e) => e.skillId === s.skillId)?.outcome;
							return (
								<li key={s.skillId} className="flex items-center gap-3 px-3 py-1.5">
									<span className="min-w-0 flex-1 truncate">{skillName(s.skillId)}</span>
									<span className="tabular-nums text-muted-foreground">{round1(s.earned)}/{round1(s.points)} · {pct(s.earned, s.points)}%</span>
									<span className={cn("w-24 text-right text-xs", effect === "miss" ? "text-destructive" : "text-muted-foreground")}>{effect === "miss" ? "Study next" : "Clean solve"}</span>
								</li>
							);
						})}
					</ul>
				</section>

				{grade.sections.length > 1 && (
					<section aria-label="By section">
						<h2 className="text-sm font-medium">By section</h2>
						<ul className="mt-2 divide-y rounded-md border text-sm">
							{grade.sections.map((s) => (
								<li key={s.title} className="flex items-center gap-3 px-3 py-1.5"><span className="min-w-0 flex-1 truncate">{s.title}</span>
									<span className="tabular-nums text-muted-foreground">{round1(s.earned)}/{round1(s.points)} · {s.correct}/{s.items} correct</span></li>
							))}
						</ul>
					</section>
				)}

				<section aria-label="Missed questions" data-testid="practice-missed">
					<h2 className="text-sm font-medium">{missed.length ? `Missed (${missed.length})` : "Nothing missed"}</h2>
					<ol className="mt-2 space-y-3">
						{missed.map((m) => (
							<li key={m.id} className="rounded-md border p-3 text-sm">
								<p className="text-xs text-muted-foreground">Question {m.number} · {round1(m.points)} pts · {skillName(m.skill)}</p>
								<p className="mt-1 whitespace-pre-wrap">{m.prompt}</p>
								<p className="mt-2"><span className="text-muted-foreground">Your answer:</span> {m.answered ? m.given : <em>blank</em>}</p>
								<p><span className="text-muted-foreground">Correct answer:</span> <strong>{m.expected}</strong></p>
								{m.explanation && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{m.explanation}</p>}
							</li>
						))}
					</ol>
				</section>
			</div>
		</div>
	);
}

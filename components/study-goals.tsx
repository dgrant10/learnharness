"use client";

/**
 * Study Goals screen: one Today queue across exams, a skill path per exam,
 * and the add-exam flow (import → proposal → confirm date and scope).
 * Every block opens one Teaching or Practice chat through the ordinary
 * opening-prompt hand-over; the server owns scheduling and evidence.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, DumbbellIcon, GraduationCapIcon, LockIcon, PauseIcon, PlayIcon, PencilIcon, PlusIcon, SkipForwardIcon, XIcon } from "lucide-react";
import { goalReadiness, masteryFormat, MASTERY_KINDS, READINESS, isStudyAnswerKeyName, isSuspiciousStudySourceName, renormalizeWeights, watchTodayRefresh, weightsTotal100 } from "@/src/core";
import type {
	ExamPart,
	ExamProposal,
	MasteryFormat,
	MasterySummary,
	PracticeExamSummary,
	MasterySectionKind,
	TopicMedal,
	GoalGuide,
	GoalProgress,
	ProposalRecord,
	Readiness,
	StudyGoal,
	StudySettings,
	StudySkill,
	StudySource,
	TodayBlock,
	TodayQueue,
} from "@/src/core";
import { ImportPracticeExamButton, PracticeExamsPanel } from "@/components/study-practice-exams";
import { ExamQuestions, ExamTimer, useTimedExam } from "@/components/study-exam";
import { AchievementNote, MasteredBadge, MasteryPanel, MEDALS, type Earned } from "@/components/study-mastery";
import { KnowledgeBuckets, READINESS_POLL_MS, ReadinessMeter, ReadinessRow } from "@/components/study-readiness";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { stashOpeningPrompt, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { cn } from "@/lib/utils";

interface TodayView {
	queue: TodayQueue;
	goals: StudyGoal[];
	progress: GoalProgress[];
	settings: StudySettings;
	sources: StudySource[];
	/** Short notices from the server, e.g. a practice session's progress awaiting a retry. */
	warnings?: string[];
	/** One-time notices from the server (shown once, then gone). */
	notices?: string[];
	rehearsals: Record<string, RehearsalSummary>;
	practiceExams: Record<string, PracticeExamSummary[]>;
	guides: Record<string, GoalGuide>;
	mastery: Record<string, MasterySummary>;
	achievements: Record<string, { medals: Record<string, TopicMedal>; badges: string[] }>;
	streak: number;
}

/** What has been earned, for the one celebration note. */
function earnedAchievements(view: TodayView): Earned[] {
	const earned = view.goals.flatMap((goal) => {
		const name = (skillId: string) => goal.skills.find((skill) => skill.id === skillId)?.name ?? skillId;
		const own = view.achievements[goal.id];
		return [
			// Gold arrives with a pass, which its results screen celebrates.
			...Object.entries(own?.medals ?? {}).filter(([, medal]) => medal !== "gold")
				.map(([skillId, medal]) => ({ key: `medal:${goal.id}:${skillId}:${medal}`, text: `${MEDALS[medal].icon} ${MEDALS[medal].label}: ${name(skillId)}` })),
			...(own?.badges ?? []).map((skillId) => ({ key: `badge:${goal.id}:${skillId}`, text: `🎯 ${name(skillId)} ×3 clean` })),
		];
	});
	if (view.streak > 1) earned.push({ key: `streak:${view.streak}`, text: `🔥 ${view.streak}-day streak` });
	return earned;
}

interface RehearsalSummary { available: boolean; inProgress: boolean; score?: number; questions: number }

const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, init);
	const body = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
	return body;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export function countdown(deadlineAt: number | null, now: number): string {
	if (deadlineAt === null) return "No date";
	const hours = (deadlineAt - now) / 3_600_000;
	if (hours <= 0) return "Past";
	if (hours < 48) return `In ${Math.max(1, Math.round(hours))} h`;
	return `In ${Math.round(hours / 24)} days`;
}

/** Today rows name the exam, its course and its date, so same-titled exams stay distinguishable. */
export function goalLabel(goal?: Pick<StudyGoal, "title" | "course" | "deadline">): string {
	if (!goal) return "";
	return [goal.title, goal.course, goal.deadline?.date].filter(Boolean).join(" · ");
}

export function StudyGoalsScreen() {
	const router = useRouter();
	const [view, setView] = useState<TodayView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const [imported, setImported] = useState<{ ok: string[]; errors: string[] }>();
	const tz = useMemo(browserTz, []);
	const now = Date.now();

	const refresh = useCallback(async () => {
		try {
			setView(await api<TodayView>(`/api/study-goals?tz=${encodeURIComponent(tz)}`));
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}, [tz]);
	useEffect(() => { void refresh(); }, [refresh]);
	// Reload when the window regains focus and once after the logical day rolls over.
	const dayStartHour = view?.settings.dayStartHour ?? 4;
	useEffect(() => watchTodayRefresh({
		refresh: () => void refresh(), tz, dayStartHour, focusTarget: window, visibilityTarget: document,
	}), [refresh, tz, dayStartHour]);
	// Progress made elsewhere (another window, a turn still finishing) appears without a reload.
	const [stale, setStale] = useState(false);
	useEffect(() => {
		const timer = setInterval(async () => {
			if (document.visibilityState === "hidden") return;
			try {
				const next = await api<TodayView>(`/api/study-goals?tz=${encodeURIComponent(tz)}`);
				// Notices are sent once, so a background read must not drop the ones on screen.
				setView((prev) => ({ ...next, notices: [...new Set([...(prev?.notices ?? []), ...(next.notices ?? [])])] }));
				setStale(false);
			} catch {
				setStale(true);
			}
		}, READINESS_POLL_MS);
		return () => clearInterval(timer);
	}, [tz]);

	const run = async (key: string, fn: () => Promise<void>) => {
		setBusy(key);
		try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(null); }
	};

	const launch = (goalId: string, skillId: string, type?: "teach" | "practice") => run(`launch:${goalId}:${skillId}`, async () => {
		const result = await api<{ chatId: string; openingText: string; needsOpening: boolean }>("/api/study-goals/launch", json("POST", { goalId, skillId, type, tz }));
		if (result.needsOpening && !stashOpeningPrompt(result.chatId, result.openingText)) throw new Error(OPENING_PROMPT_FAILURE);
		router.push(`/chat/${result.chatId}`);
	});
	const skip = (goalId: string, skillId: string) => run(`skip:${goalId}:${skillId}`, async () => {
		await api("/api/study-goals/skip", json("POST", { goalId, skillId, tz }));
		await refresh();
	});
	const togglePause = (goal: StudyGoal) => run(`pause:${goal.id}`, async () => {
		await api(`/api/study-goals/goals/${goal.id}`, json("PATCH", { status: goal.status === "active" ? "paused" : "active" }));
		await refresh();
	});
	const saveGoal = async (goalId: string, body: unknown) => {
		await api(`/api/study-goals/goals/${goalId}`, json("PUT", body));
		await refresh();
	};
	const setBudget = (dailyMinutes: number) => run("budget", async () => {
		await api("/api/study-goals", json("PUT", { dailyMinutes }));
		await refresh();
	});

	const skillName = (b: TodayBlock) => {
		const goal = view?.goals.find((g) => g.id === b.goalId);
		return { goal, skill: goal?.skills.find((s) => s.id === b.skillId) };
	};

	const exams = (view?.goals ?? []).flatMap((goal) => {
		const progress = view!.progress.find((p) => p.goalId === goal.id);
		return progress ? [{ goal, deadlineAt: progress.deadlineAt, readiness: goalReadiness(goal, progress, now, tz, view!.settings.dayStartHour) }] : [];
	});

	return (
		<div className="flex h-dvh min-w-0 flex-col">
			<TopBar>
				<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">Study goals</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
				<ImportPracticeExamButton onDone={async (message) => { setImported(message); await refresh(); }} />
				<Button variant="ghost" size="sm" onClick={() => setAdding(true)} data-testid="study-add-exam"><PlusIcon className="size-4" /> Add exam</Button>
			</TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6">
					{error && <p role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{error}</p>}
					{view?.warnings?.map((warning) => <p key={warning} role="status" data-testid="study-warning" className="rounded-md border border-warning/40 px-3 py-2 text-sm text-warning">{warning}</p>)}
					{view?.notices?.map((notice) => <p key={notice} role="status" data-testid="study-notice" className="rounded-md border px-3 py-2 text-sm text-muted-foreground">{notice}</p>)}
					{imported?.ok.map((line) => <p key={line} role="status" data-testid="study-import-ok" className="rounded-md border px-3 py-2 text-sm">{line}</p>)}
					{imported?.errors.map((line) => <p key={line} role="alert" data-testid="study-import-error" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">{line}</p>)}
					{stale && <p role="status" className="text-xs text-muted-foreground">Progress is not updating right now. Retrying.</p>}
					{adding && <AddExam tz={tz} onCancel={() => setAdding(false)} onDone={async () => { setAdding(false); await refresh(); }} />}
					{!view ? <p role="status" className="text-sm text-muted-foreground">Loading…</p> : (
						<>
							<AchievementNote earned={earnedAchievements(view)} />
							{exams.length > 0 && (
								<ul aria-label="Exam readiness" className="grid gap-2 sm:grid-cols-2">
									{exams.map(({ goal, readiness }) => <ReadinessRow key={goal.id} goalId={goal.id} label={goalLabel(goal)} readiness={readiness} />)}
								</ul>
							)}
							<TodayCard view={view} now={now} busy={busy} skillName={skillName} onStart={(b) => launch(b.goalId, b.skillId, b.type)} onOpen={(chatId) => router.push(`/chat/${chatId}`)} onSkip={(b) => skip(b.goalId, b.skillId)} onBudget={setBudget} />
							{view.goals.length === 0 && !adding && (
								<p className="text-sm text-muted-foreground">No exams yet. Add one from your syllabus, study guide or a Canvas exam folder.</p>
							)}
							{exams.map(({ goal, readiness, deadlineAt }) => (
								<ExamPath key={goal.id} goal={goal} readiness={readiness} guide={view.guides[goal.id]!} deadlineAt={deadlineAt} now={now} busy={busy}
									tz={tz} sourceName={(id) => view.sources.find((x) => x.id === id)?.name ?? "source"} onLaunch={(skillId, type) => launch(goal.id, skillId, type)} onPause={() => togglePause(goal)} onSave={(body) => saveGoal(goal.id, body)}
									sources={view.sources.filter((source) => goal.sourceIds.includes(source.id))} onRefresh={refresh} rehearsal={view.rehearsals[goal.id]} practiceExams={view.practiceExams[goal.id] ?? []}
									mastery={view.mastery[goal.id]!} achievements={view.achievements[goal.id]!} />
							))}
						</>
					)}
				</div>
			</div>
		</div>
	);
}

function TodayCard({ view, now, busy, skillName, onStart, onOpen, onSkip, onBudget }: {
	view: TodayView; now: number; busy: string | null;
	skillName: (b: TodayBlock) => { goal?: StudyGoal; skill?: { name: string } };
	onStart: (b: TodayBlock) => void; onOpen: (chatId: string) => void; onSkip: (b: TodayBlock) => void; onBudget: (minutes: number) => void;
}) {
	const { queue } = view;
	const pct = Math.min(100, Math.round((queue.usedMinutes / Math.max(1, queue.budgetMinutes)) * 100));
	const next = queue.upcoming[0];
	return (
		<section aria-labelledby="today-heading" className="rounded-xl border bg-card p-4" data-testid="study-today">
			<div className="flex items-center gap-3">
				<div className="relative size-12 shrink-0" aria-hidden="true">
					<div className="absolute inset-0 rounded-full" style={{ background: `conic-gradient(var(--primary) ${pct * 3.6}deg, var(--muted) 0deg)` }} />
					<div className="absolute inset-1.5 flex items-center justify-center rounded-full bg-card text-[11px] font-medium">{pct}%</div>
				</div>
				<div className="min-w-0 flex-1">
					<h2 id="today-heading" className="text-lg font-medium">Today</h2>
					<p className="text-xs text-muted-foreground">{queue.usedMinutes} of {queue.budgetMinutes} min · {queue.localDate}
						{view.streak > 0 && <span data-testid="study-streak"> · 🔥 {view.streak}-day streak</span>}</p>
				</div>
				<label className="flex items-center gap-1 text-xs text-muted-foreground">
					Daily
					<select className="rounded border bg-background px-1 py-0.5 text-xs" value={queue.budgetMinutes} disabled={busy === "budget"}
						onChange={(e) => onBudget(Number(e.target.value))}>
						{[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} min</option>)}
					</select>
				</label>
			</div>
			{next && <p className="mt-3 text-sm">Next: <span className="font-medium">{skillName(next).skill?.name ?? next.skillId}</span></p>}
			<ol className="mt-3 flex flex-col gap-2">
				{queue.done.map((b) => {
					const { goal, skill } = skillName(b);
					return (
						<li key={b.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm text-muted-foreground">
							<CheckIcon className="size-4 shrink-0 text-primary" aria-label="Started" />
							<span className="min-w-0 flex-1 truncate">{skill?.name ?? b.skillId} <span className="text-xs">· {goalLabel(goal)}</span></span>
							{b.chatId && <Button variant="ghost" size="sm" onClick={() => onOpen(b.chatId!)}>Open</Button>}
						</li>
					);
				})}
				{queue.upcoming.map((b) => {
					const { goal, skill } = skillName(b);
					const Icon = b.type === "teach" ? GraduationCapIcon : DumbbellIcon;
					return (
						<li key={b.id} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm" data-testid="study-block">
							<Icon className="size-4 shrink-0" aria-hidden="true" />
							<div className="min-w-0 flex-1">
								<p className="truncate font-medium">{skill?.name ?? b.skillId}</p>
								<p className="truncate text-xs text-muted-foreground">
									{b.recheck ? "Practice re-check" : b.type === "teach" ? "Learn" : "Practice"} · {b.minutes} min · {goalLabel(goal)}
									{b.reason === "deadline48h" ? ` · exam ${countdown(b.deadlineAt, now).toLowerCase()}` : b.reason === "review" ? " · review" : ""}
								</p>
							</div>
							<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => onStart(b)}><PlayIcon className="size-3.5" /> Start</Button>
							<Button variant="ghost" size="icon" aria-label="Skip until tomorrow" title="Skip until tomorrow" disabled={busy !== null} onClick={() => onSkip(b)}><SkipForwardIcon className="size-4" /></Button>
						</li>
					);
				})}
			</ol>
			{queue.upcoming.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{queue.usedMinutes >= queue.budgetMinutes ? "Today's budget is done." : "Nothing queued for today."}</p>}
		</section>
	);
}

function ExamPath({ goal, readiness, guide, deadlineAt, now, busy, tz, sourceName, onLaunch, onPause, onSave, sources, onRefresh, rehearsal, mastery, achievements, practiceExams }: {
	practiceExams: PracticeExamSummary[];
	mastery: MasterySummary; achievements: TodayView["achievements"][string]; goal: StudyGoal; sources: StudySource[]; onRefresh: () => Promise<void>; rehearsal?: RehearsalSummary; readiness: Readiness; guide: GoalGuide; deadlineAt: number | null; now: number; busy: string | null; tz: string; sourceName: (id: string) => string;
	onLaunch: (skillId: string, type?: "teach" | "practice") => void; onPause: () => void; onSave: (body: unknown) => Promise<void>;
}) {
	const [editing, setEditing] = useState(false);
	const [reconfirm, setReconfirm] = useState<ProposalRecord | null>(null);
	const [reconfirmError, setReconfirmError] = useState<string>();
	const eligible = sources.filter((source) => !source.excluded && !isStudyAnswerKeyName(source.name));
	const nameOf = (skillId: string) => goal.skills.find((s) => s.id === skillId)?.name ?? skillId;
	const { step } = guide;
	const masteryExam = useTimedExam("/api/study-goals/mastery", goal.id, onRefresh);
	// Once Ready, the Mastery Exam is the next step.
	const examNext = mastery.unlocked && goal.status === "active" && !goal.scopeNeedsConfirmation && !readiness.past;
	// Close to the exam with Shaky topics left, a re-check comes before a practice exam.
	const urgent = deadlineAt !== null && deadlineAt > now && deadlineAt - now <= READINESS.urgentHours * 3_600_000;
	const recheckFirst = urgent && readiness.status !== "ready" && readiness.shaky.length > 0
		? nameOf(step?.kind === "recheck" ? step.skillId : readiness.shaky[0]!.skillId) : null;
	async function startReconfirm() {
		setReconfirmError(undefined);
		try {
			const { record } = await api<{ record: ProposalRecord }>("/api/study-goals/proposals", json("POST", { sourceIds: eligible.map((source) => source.id) }));
			setReconfirm(record);
		} catch (failure) {
			setReconfirmError(failure instanceof Error ? failure.message : String(failure));
		}
	}
	if (editing || reconfirm) {
		return (
			<GoalForm
				ariaLabel={`${reconfirm ? "Re-confirm" : "Edit"} ${goal.title}`} testId="study-edit" heading={reconfirm ? "Re-confirm date and scope" : "Edit date and scope"}
				intro={reconfirm ? "A source for this exam is no longer eligible. Check the date, format and skills, then confirm. Your progress stays." : "Change the date, format or skills. Skills you keep stay linked to their progress."}
				initial={{ title: goal.title, course: goal.course ?? "", dated: goal.deadline !== null, date: goal.deadline?.date ?? "", time: goal.deadline?.time ?? "", formatDescription: goal.format.description, parts: goal.format.parts, mastery: goal.mastery, skills: goal.skills.map((k) => ({ id: k.id, name: k.name, description: k.description, weight: k.weight, itemType: k.itemType, partLabels: k.partLabels, evidence: k.evidence })) }}
				dateNote={goal.deadline ? undefined : <p className="mt-0.5 text-xs text-muted-foreground">This goal has no date yet. Untick "No date yet" and pick one to boost it as the exam gets close.</p>}
				sourceName={sourceName} tz={goal.deadline?.tz ?? goal.tz ?? tz} submitLabel="Save" backLabel="Cancel"
				onSubmit={async (body) => { await onSave(reconfirm ? { ...(body as object), proposalKey: reconfirm.key } : body); setEditing(false); setReconfirm(null); }} onBack={() => { setEditing(false); setReconfirm(null); }}
			/>
		);
	}
	return (
		<section id={`goal-${goal.id}`} aria-label={goal.title} className={cn("rounded-xl border p-4", goal.status === "paused" && "opacity-70")} data-testid="study-exam">
			<div className="flex items-start gap-3">
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-lg font-medium">{goal.title}</h2>
					<p className="text-xs text-muted-foreground">
						{goal.course ? `${goal.course} · ` : ""}{goal.deadline ? `${goal.deadline.date}${goal.deadline.time ? ` ${goal.deadline.time}` : ""}` : "No date yet"}
						{goal.status === "paused" ? " · paused" : ""}
					</p>
					{mastery.mastered && <MasteredBadge mastered={mastery.mastered} />}
				</div>
				<Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setEditing(true)} data-testid="study-edit-goal"><PencilIcon className="size-3.5" /> Edit</Button>
				<Button variant="ghost" size="sm" disabled={busy !== null} onClick={onPause}>
					{goal.status === "active" ? <><PauseIcon className="size-3.5" /> Pause</> : <><PlayIcon className="size-3.5" /> Resume</>}
				</Button>
			</div>
			{goal.scopeNeedsConfirmation && (
				<div role="alert" className="mt-3 rounded-md border border-warning/50 px-3 py-2 text-sm" data-testid="study-reconfirm-banner">
					<p>A source for this exam was excluded or is not eligible. Study blocks and rehearsals for this exam are paused until you re-confirm. Your progress is kept.</p>
					{eligible.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Include or import an eligible source first.</p>}
					{reconfirmError && <p className="mt-1 text-xs text-destructive">{reconfirmError}</p>}
					<Button size="sm" variant="outline" className="mt-2" disabled={busy !== null || eligible.length === 0} onClick={() => void startReconfirm()} data-testid="study-reconfirm">Re-confirm</Button>
				</div>
			)}
			<div className="mt-3">
				<ReadinessMeter goalId={goal.id} readiness={readiness} />
			</div>
			{examNext ? (
				<div className="mt-3 flex items-center gap-3">
					<Button disabled={busy !== null || masteryExam.pending || masteryExam.answering} onClick={() => masteryExam.start()} data-testid="study-continue"><PlayIcon className="size-4" /> Continue</Button>
					<span className="min-w-0 truncate text-sm text-muted-foreground">{mastery.inProgress ? "Resume Mastery Exam" : "🏆 Take Mastery Exam"}</span>
				</div>
			) : step ? (
				<div className="mt-3 flex items-center gap-3">
					<Button disabled={busy !== null} onClick={() => onLaunch(step.skillId, step.type)} data-testid="study-continue"><PlayIcon className="size-4" /> Continue</Button>
					<span className="min-w-0 truncate text-sm text-muted-foreground">
						{step.kind === "learn" ? "Learn" : step.kind === "recheck" ? "Re-check" : step.kind === "fix" ? "Fix" : "Practice"}: {nameOf(step.skillId)}
					</span>
				</div>
			) : goal.status === "active" && !goal.scopeNeedsConfirmation && <p className="mt-3 text-sm text-muted-foreground">Nothing more is due for this exam today.</p>}
			<KnowledgeBuckets readiness={readiness} locked={guide.locked} medals={achievements.medals} badges={achievements.badges} disabled={busy !== null} onPractice={(skillId) => onLaunch(skillId, "practice")} />
			{(rehearsal?.available || rehearsal?.inProgress || rehearsal?.score !== undefined) &&
				<RehearsalPanel goal={goal} summary={rehearsal} unlocked={readiness.status === "ready" || guide.allPassed} recheckFirst={recheckFirst} onRefresh={onRefresh} />}
			<PracticeExamsPanel goalId={goal.id} exams={practiceExams} />
			<MasteryPanel goal={goal} summary={mastery} readiness={readiness} exam={masteryExam} />
			{sources.length > 0 && <details className="mt-3 text-sm"><summary>Sources</summary>
				<StudySourceRows sources={sources} onToggle={async () => onRefresh()} />
			</details>}
		</section>
	);
}

// ─── Add exam: import → proposal → confirm ──────────────────────────────────

interface DraftSkill { id?: string; itemType?: StudySkill["itemType"]; name: string; description?: string; weight: number; partLabels: string[]; evidence: ExamProposal["skills"][number]["evidence"] }

function AddExam({ tz, onCancel, onDone }: { tz: string; onCancel: () => void; onDone: () => Promise<void> }) {
	const [sources, setSources] = useState<StudySource[]>([]);
	const [notices, setNotices] = useState<string[]>([]);
	const [folder, setFolder] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [proposal, setProposal] = useState<ProposalRecord | null>(null);

	/** Adds new sources by id; returns "duplicate skipped" notices for ones already listed. */
	const addSources = (incoming: StudySource[], serverDuplicates: string[] = []): string[] => {
		const known = new Set(sources.map((s) => s.id));
		const fresh: StudySource[] = [];
		const notes = serverDuplicates.map((name) => `${name}: duplicate skipped`);
		for (const s of incoming) {
			if (known.has(s.id)) { notes.push(`${s.name}: duplicate skipped`); continue; }
			known.add(s.id);
			fresh.push(s);
		}
		if (fresh.length) setSources((prev) => [...prev, ...fresh]);
		return notes;
	};
	const step = async (key: string, fn: () => Promise<void>) => {
		setBusy(key); setError(null);
		try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(null); }
	};
	const upload = (files: FileList | null) => files && files.length > 0 && step("upload", async () => {
		const form = new FormData();
		for (const f of Array.from(files)) form.append("files", f);
		const result = await api<{ sources: StudySource[]; refused: Array<{ name: string; error: string }>; duplicates?: string[] }>("/api/study-goals/import", { method: "POST", body: form });
		const dupes = addSources(result.sources, result.duplicates);
		setNotices([...result.refused.map((r) => `${r.name}: ${r.error}`), ...dupes]);
	});
	const canvas = () => step("canvas", async () => {
		const result = await api<{ sources: StudySource[]; refused: Array<{ name: string; error: string }>; duplicates?: string[]; canvas?: { skippedAnswerKeys: number } }>("/api/study-goals/import-canvas", json("POST", { folder, tz }));
		const dupes = addSources(result.sources, result.duplicates);
		setNotices([...result.refused.map((r) => `${r.name}: ${r.error}`), ...dupes, ...(result.canvas?.skippedAnswerKeys ? [`Skipped ${result.canvas.skippedAnswerKeys} answer-key file(s).`] : [])]);
	});
	const propose = () => step("propose", async () => {
		const { record } = await api<{ record: ProposalRecord }>("/api/study-goals/proposals", json("POST", { sourceIds: sources.map((s) => s.id) }));
		setProposal(record);
	});

	if (proposal) return <ConfirmExam tz={tz} record={proposal} sources={sources} onBack={() => setProposal(null)} onDone={onDone} />;
	return (
		<section aria-label="Add exam" className="rounded-xl border bg-card p-4" data-testid="study-intake">
			<div className="flex items-center">
				<h2 className="flex-1 text-lg font-medium">Add an exam</h2>
				<Button variant="ghost" size="icon" aria-label="Cancel" onClick={onCancel}><XIcon className="size-4" /></Button>
			</div>
			<p className="mt-1 text-sm text-muted-foreground">Import your syllabus, study guide or exam info. We propose the date, format and skills; you confirm.</p>
			<div className="mt-3 flex flex-col gap-3">
				<label className="text-sm">
					<span className="mb-1 block text-xs text-muted-foreground">Files (PDF, Markdown, text)</span>
					<input type="file" multiple accept=".pdf,.md,.markdown,.txt" disabled={busy !== null} onChange={(e) => void upload(e.target.files)} />
				</label>
				<div className="flex items-end gap-2">
					<label className="min-w-0 flex-1 text-sm">
						<span className="mb-1 block text-xs text-muted-foreground">Or a Canvas Study exam folder (contains exam-manifest.json)</span>
						<Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="~/Documents/CSU-Canvas-Archive/…/_exams/final" />
					</label>
					<Button variant="outline" size="sm" disabled={busy !== null || !folder.trim()} onClick={() => void canvas()}>Read folder</Button>
				</div>
				{sources.length > 0 && <StudySourceRows sources={sources} disabled={busy !== null} onToggle={(updated) => setSources((prev) => prev.map((source) => source.id === updated.id ? updated : source))} />}
				{notices.map((n) => <p key={n} className="text-xs text-muted-foreground">{n}</p>)}
				{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
				<div><Button disabled={busy !== null || sources.every((source) => source.excluded)} onClick={() => void propose()}>{busy === "propose" ? "Reading…" : "Propose exam plan"}</Button></div>
			</div>
		</section>
	);
}

function ConfirmExam({ tz, record, sources, onBack, onDone }: { tz: string; record: ProposalRecord; sources: StudySource[]; onBack: () => void; onDone: () => Promise<void> }) {
	const p = record.proposal;
	const sourceName = (id: string) => sources.find((s) => s.id === id)?.name ?? "source";
	return (
		<GoalForm
			ariaLabel="Confirm exam" testId="study-confirm" heading="Confirm date and scope"
			intro="Check what we found. Edit anything that's wrong. Quotes show where each fact came from."
			initial={{ title: p.title, course: p.course ?? "", dated: p.date !== null, date: p.date?.value ?? "", time: p.date?.time ?? "", formatDescription: p.format.description, parts: p.format.parts, skills: p.skills.map((s) => ({ name: s.name, description: s.description, weight: s.weight, partLabels: s.partLabels, evidence: s.evidence })) }}
			dateEvidence={p.date?.evidence} noDateFound={p.date === null}
			sourceName={sourceName} tz={tz} submitLabel="Confirm" submitTestId="study-confirm-submit" backLabel="Back"
			onSubmit={async (body) => { await api("/api/study-goals/goals", json("POST", { ...(body as object), proposalKey: record.key })); await onDone(); }}
			onBack={onBack}
		/>
	);
}

interface GoalDraft { mastery?: MasteryFormat; title: string; course: string; dated: boolean; date: string; time: string; formatDescription: string; parts: ExamPart[]; skills: DraftSkill[] }

/** The shared date-and-scope form: confirming a proposal and editing a confirmed goal. */
function GoalForm({ ariaLabel, testId, heading, intro, initial, dateEvidence, noDateFound, dateNote, sourceName, tz, submitLabel, submitTestId, backLabel, onSubmit, onBack }: {
	ariaLabel: string; testId: string; heading: string; intro: string; initial: GoalDraft;
	dateEvidence?: { sourceId: string; quote: string; locator?: string }[]; noDateFound?: boolean; dateNote?: React.ReactNode;
	sourceName: (id: string) => string; tz: string; submitLabel: string; submitTestId?: string; backLabel: string;
	onSubmit: (body: unknown) => Promise<void>; onBack: () => void;
}) {
	const [title, setTitle] = useState(initial.title);
	const [course, setCourse] = useState(initial.course);
	const [dated, setDated] = useState(initial.dated);
	const [date, setDate] = useState(initial.date);
	const [time, setTime] = useState(initial.time);
	const [parts, setParts] = useState<ExamPart[]>(initial.parts);
	const [skills, setSkills] = useState<DraftSkill[]>(initial.skills);
	const [acceptedTotal, setAcceptedTotal] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// Left unset, the exam follows the course default.
	const [mastery, setMastery] = useState(initial.mastery);
	const weights = skills.map((s) => s.weight);
	const totalWeight = weights.reduce((n, w) => n + (Number.isFinite(w) ? w : 0), 0);
	const offTotal = !weightsTotal100(weights);
	const weightsBlocked = offTotal && acceptedTotal !== totalWeight;
	const rescale = () => {
		const next = renormalizeWeights(weights);
		if (next) setSkills(skills.map((s, i) => ({ ...s, weight: next[i]! })));
	};

	const submit = async () => {
		setBusy(true); setError(null);
		try {
			await onSubmit({
				title, course: course || undefined,
				deadline: dated ? { date, ...(time ? { time } : {}), tz } : null, tz,
				format: { description: initial.formatDescription, parts }, skills,
				mastery: mastery && { ...mastery, sections: mastery.sections.filter((section) => section.count > 0) },
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};
	const quote = (ev: { sourceId: string; quote: string; locator?: string }[]) => ev.length > 0 && (
		<p className="mt-0.5 text-xs text-muted-foreground">“{ev[0]!.quote}” — {sourceName(ev[0]!.sourceId)}{ev[0]!.locator ? `, ${ev[0]!.locator}` : ""}</p>
	);

	return (
		<section aria-label={ariaLabel} className="rounded-xl border bg-card p-4" data-testid={testId}>
			<h2 className="text-lg font-medium">{heading}</h2>
			<p className="mt-1 text-sm text-muted-foreground">{intro}</p>
			<div className="mt-4 grid gap-3 sm:grid-cols-2">
				<label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">Exam</span><Input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
				<label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">Course</span><Input value={course} onChange={(e) => setCourse(e.target.value)} /></label>
			</div>
			<fieldset className="mt-4">
				<legend className="text-xs text-muted-foreground">Exam date</legend>
				<div className="mt-1 flex flex-wrap items-center gap-2">
					<Input type="date" className="w-44" value={date} disabled={!dated} onChange={(e) => setDate(e.target.value)} aria-label="Exam date" />
					<Input type="time" className="w-32" value={time} disabled={!dated} onChange={(e) => setTime(e.target.value)} aria-label="Start time (optional)" />
					<label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={!dated} onChange={(e) => setDated(!e.target.checked)} /> No date yet</label>
				</div>
				{dateEvidence ? quote(dateEvidence) : noDateFound ? <p className="mt-0.5 text-xs text-muted-foreground">No date found in your sources.</p> : null}
				{dateNote}
				{dated && !time && <p className="mt-0.5 text-xs text-muted-foreground">Without a time, the deadline is the start of the exam day.</p>}
			</fieldset>
			<fieldset className="mt-4">
				<legend className="text-xs text-muted-foreground">Format · {parts.reduce((n, x) => n + x.points, 0)} points</legend>
				<ul className="mt-1 flex flex-col gap-1">
					{parts.map((part, i) => (
						<li key={i} className="text-sm">
							<div className="flex items-center gap-2">
								<Input className="flex-1" value={part.label} aria-label="Part name" onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
								<Input type="number" className="w-20" value={part.points} aria-label="Points" onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, points: Number(e.target.value) } : x)))} />
								<span className="w-28 text-xs text-muted-foreground">{part.itemCount ? `${part.itemCount} × ` : ""}{part.itemType}</span>
							</div>
							{quote(part.evidence)}
						</li>
					))}
				</ul>
			</fieldset>
			<fieldset className="mt-4">
				<legend className="text-xs text-muted-foreground">Skills · weights total {Math.round(totalWeight * 10) / 10}%</legend>
				<ul className="mt-1 flex flex-col gap-1">
					{skills.map((s, i) => (
						<li key={i} className="text-sm">
							<div className="flex items-center gap-2">
								<Input className="flex-1" value={s.name} aria-label="Skill" onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
								<select className="rounded-md border bg-background px-2 py-1" aria-label="Skill exam format" value={s.itemType ?? ""} onChange={(e) => {
									const value = e.target.value;
									setSkills(skills.map((row, index) => index === i ? { ...row, itemType: value === "multiple-choice" || value === "problem" ? value : undefined } : row));
								}}>
									<option value="">From exam part</option>
									<option value="multiple-choice">Multiple choice</option>
									<option value="problem">Worked problem</option>
								</select>
								<Input type="number" className="w-20" value={s.weight} aria-label="Weight %" onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))} />
								<Button variant="ghost" size="icon" aria-label={`Remove ${s.name}`} onClick={() => setSkills(skills.filter((_, j) => j !== i))}><XIcon className="size-4" /></Button>
							</div>
							{quote(s.evidence)}
						</li>
					))}
				</ul>
				<Button variant="ghost" size="sm" className="mt-1" onClick={() => setSkills([...skills, { name: "", weight: 0, partLabels: [], evidence: [] }])}><PlusIcon className="size-3.5" /> Add skill</Button>
				{offTotal && (
					<div role="alert" className="mt-2 rounded-md border border-warning/50 px-3 py-2 text-sm" data-testid="study-weights-warning">
						<p>Weights total {Math.round(totalWeight * 10) / 10}%, not 100%. Fix them, rescale, or keep them as they are.</p>
						<div className="mt-1 flex gap-2">
							<Button size="sm" variant="outline" disabled={totalWeight <= 0} onClick={rescale} data-testid="study-weights-rescale">Rescale to 100%</Button>
							<Button size="sm" variant="ghost" disabled={acceptedTotal === totalWeight} onClick={() => setAcceptedTotal(totalWeight)} data-testid="study-weights-accept">{acceptedTotal === totalWeight ? "Keeping as is" : `Keep ${Math.round(totalWeight * 10) / 10}%`}</Button>
						</div>
					</div>
				)}
			</fieldset>
			<MasteryFields format={mastery ?? masteryFormat({ title, course })} onChange={setMastery} />
			{error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
			<div className="mt-4 flex gap-2">
				<Button disabled={busy || (dated && !date) || weightsBlocked} onClick={() => void submit()} data-testid={submitTestId}>{submitLabel}</Button>
				<Button variant="ghost" onClick={onBack}>{backLabel}</Button>
			</div>
		</section>
	);
}

const MASTERY_LABELS: Record<MasterySectionKind, string> = { "true-false": "True/False", "multiple-choice": "Multiple choice", problem: "Open problems" };

function MasteryFields({ format, onChange }: { format: MasteryFormat; onChange: (format: MasteryFormat) => void }) {
	const rows = MASTERY_KINDS.map((kind) => format.sections.find((section) => section.kind === kind)
		?? { kind, count: 0, points: 0, minutesEach: kind === "problem" ? 10 : 2 });
	const set = (kind: MasterySectionKind, field: "count" | "points" | "minutesEach", value: number) =>
		onChange({ ...format, sections: rows.map((row) => row.kind === kind ? { ...row, [field]: value } : row) });
	return (
		<fieldset className="mt-4" data-testid="study-mastery-format">
			<legend className="text-xs text-muted-foreground">Mastery Exam format</legend>
			{rows.map((row) => (
				<div key={row.kind} className="mt-1 flex flex-wrap items-center gap-2 text-sm">
					<span className="w-32">{MASTERY_LABELS[row.kind]}</span>
					{([["count", "questions"], ["points", "points"], ["minutesEach", "min each"]] as const).map(([field, unit]) => (
						<label key={field} className="flex items-center gap-1 text-xs text-muted-foreground">
							<Input type="number" min={0} className="w-20" value={row[field]} aria-label={`${MASTERY_LABELS[row.kind]} ${unit}`} onChange={(e) => set(row.kind, field, Number(e.target.value))} />
							{unit}
						</label>
					))}
				</div>
			))}
			<label className="mt-2 block text-xs text-muted-foreground">Course rules for the questions
				<textarea className="mt-1 w-full rounded-md border bg-background p-2 text-sm text-foreground" rows={3} value={format.notes} onChange={(e) => onChange({ ...format, notes: e.target.value })} />
			</label>
		</fieldset>
	);
}

function StudySourceRows({ sources, onToggle, disabled }: {
	sources: StudySource[];
	onToggle: (source: StudySource) => void | Promise<void>;
	disabled?: boolean;
}) {
	const [pending, setPending] = useState<string>();
	const [error, setError] = useState<string>();
	async function toggle(source: StudySource) {
		setPending(source.id);
		setError(undefined);
		try {
			await onToggle(await api<StudySource>("/api/study-goals/sources", json("PATCH", {
				id: source.id, excluded: !source.excluded,
			})));
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setPending(undefined);
		}
	}

	return (
		<>
			<ul className="text-sm">{sources.map((source) => (
				<li key={source.id} className="flex items-center gap-2 py-1">
					<div className="min-w-0 flex-1 break-words">
						{source.name} <span className="text-xs text-muted-foreground">· {source.excluded ? "Excluded" : "Included"}</span>
						{isStudyAnswerKeyName(source.name)
							? <p className="text-xs text-destructive" data-testid="study-source-blocked">Blocked: the filename looks like an answer key or solutions. Rename the file and import it again.</p>
							: isSuspiciousStudySourceName(source.name) && <p className="text-xs text-warning">Filename looks like a past exam. Include it only if it is study material.</p>}
					</div>
					<Button variant="outline" size="sm" disabled={disabled || pending !== undefined || (source.excluded && isStudyAnswerKeyName(source.name))} onClick={() => void toggle(source)}>
						{source.excluded ? "Include" : "Exclude"}
					</Button>
				</li>
			))}</ul>
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		</>
	);
}

function RehearsalPanel({ goal, summary, unlocked, recheckFirst, onRefresh }: {
	goal: StudyGoal;
	summary: RehearsalSummary;
	unlocked: boolean;
	recheckFirst: string | null;
	onRefresh: () => Promise<void>;
}) {
	const exam = useTimedExam("/api/study-goals/rehearsal", goal.id, onRefresh);
	const { view, pending, answering, error } = exam;
	const [withProblems, setWithProblems] = useState(false);
	const score = view?.result?.score ?? summary.score;
	const start = () => exam.start({ withProblems });
	const anyway = <button type="button" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50" disabled={pending} onClick={start}>{pending ? "Preparing…" : "I want this anyway"}</button>;
	return (
		<section aria-label="Practice exam" className="mt-4 rounded-lg border p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-medium">Practice exam</h3>
				<p className="text-xs text-muted-foreground">{score === undefined ? "No score yet" : `Latest score ${Math.round(score * 100)}%`} · Target {Math.round(goal.mockTarget * 100)}%</p>
			</div>
			{!answering && (summary.available || summary.inProgress) && <div className="mt-2 flex flex-wrap items-center gap-3" data-testid="study-practice-exam">
				{summary.inProgress ? (
					<Button size="sm" variant="outline" disabled={pending} onClick={start}>{pending ? "Preparing…" : "Resume practice exam"}</Button>
				) : recheckFirst ? (
					<><span className="text-sm">Next: re-check {recheckFirst}</span>{anyway}</>
				) : unlocked ? (
					<Button size="sm" variant="outline" disabled={pending} onClick={start}>{pending ? "Preparing…" : "Take a practice exam"}</Button>
				) : (
					<><span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockIcon className="size-3.5" aria-label="Locked" /> Practice exam unlocks when you're Ready or every topic has 2 correct answers.</span>{anyway}</>
				)}
				<span className="text-xs text-muted-foreground">{summary.questions} questions · {summary.questions * 2} min</span>
				{!summary.inProgress && goal.format.parts.some((part) => part.itemType === "problem" && part.itemCount === 3) &&
					<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={withProblems} onChange={(event) => setWithProblems(event.target.checked)} /> Include 3 worked problems (+6 min)</label>}
			</div>}
			<ExamTimer exam={exam} />
			<ExamQuestions exam={exam} submitLabel="Submit practice exam" />
			{error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
		</section>
	);
}

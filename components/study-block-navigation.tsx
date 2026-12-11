"use client";

/**
 * A study chat's header controls and guide line: the exam's meter, what is
 * left to unlock the next topic, and the one button for the next step.
 * Nothing here is a hard block; there is always a way to move on.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "@/components/opening-prompt";
import { GrowthCue, READINESS_POLL_MS, ReadinessRing, useGrowthCue } from "@/components/study-readiness";
import { goalReadiness, type ActivityType, type GoalProgress, type GuideStep, type Readiness, type StudyGoal } from "@/src/core";

interface ChatTopic { skillId: string; type: ActivityType; unlockLeft: number; readyToPractice: boolean }
interface Reading { goal: StudyGoal; readiness: Readiness; topic: ChatTopic; next: GuideStep | null; streak: number; masteryReady: boolean }

const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function post<T>(url: string, body: unknown, fallback: string): Promise<T> {
	const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	const result = await response.json();
	if (!response.ok) throw new Error(result?.error ?? fallback);
	return result as T;
}

/** Progress for a study block's chat, re-read when a turn ends and while visible. */
export function useStudyChat(chatId: string, enabled: boolean, turnRunning: boolean) {
	const router = useRouter();
	const [reading, setReading] = useState<Reading>();
	const [stale, setStale] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const load = useCallback(async () => {
		try {
			const response = await fetch(`/api/study-goals/readiness?chatId=${encodeURIComponent(chatId)}&tz=${encodeURIComponent(browserTz())}`);
			if (!response.ok) throw new Error(String(response.status));
			const body = (await response.json()) as { goal: StudyGoal; progress: GoalProgress; dayStartHour: number; topic: ChatTopic; next: GuideStep | null; streak: number; masteryReady: boolean } | null;
			setReading(body ? { goal: body.goal, topic: body.topic, next: body.next, streak: body.streak, masteryReady: body.masteryReady, readiness: goalReadiness(body.goal, body.progress, Date.now(), browserTz(), body.dayStartHour) } : undefined);
			setStale(false);
		} catch {
			setStale(true);
		}
	}, [chatId]);
	useEffect(() => { if (enabled && !turnRunning) void load(); }, [load, enabled, turnRunning]);
	useEffect(() => {
		if (!enabled) return;
		const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, READINESS_POLL_MS);
		return () => clearInterval(timer);
	}, [load, enabled]);
	const cue = useGrowthCue(`chat:${reading?.goal.id}`, reading?.readiness);

	/** Leaves this block; with a step, opens that topic's chat, otherwise returns to the exams. */
	async function leave(step?: { skillId: string; type: ActivityType }) {
		setBusy(true);
		setError(undefined);
		try {
			await post("/api/study-goals/navigate", { chatId, next: false, tz: browserTz() }, "Could not leave this block.");
			if (!step || !reading) {
				router.push("/study-goals");
				return;
			}
			const result = await post<{ chatId: string; openingText: string; needsOpening: boolean }>(
				"/api/study-goals/launch", { goalId: reading.goal.id, skillId: step.skillId, type: step.type, tz: browserTz() }, "Could not open the next step.");
			if (result.needsOpening && !stashOpeningPrompt(result.chatId, result.openingText)) throw new Error(OPENING_PROMPT_FAILURE);
			router.push(`/chat/${result.chatId}`);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setBusy(false);
		}
	}

	return { reading, stale, cue, busy, error, turnRunning, leave };
}

type StudyChat = ReturnType<typeof useStudyChat>;

const skillName = (reading: Reading, skillId: string) => reading.goal.skills.find((s) => s.id === skillId)?.name ?? skillId;

function NextButton({ study }: { study: StudyChat }) {
	const { reading, busy, turnRunning, leave } = study;
	if (!reading) return null;
	const { topic, next, masteryReady } = reading;
	if (masteryReady) return <Button size="sm" disabled={busy || turnRunning} onClick={() => void leave()} data-testid="study-next">🏆 Take Mastery Exam</Button>;
	const teach = topic.type === "teach";
	if (teach && !topic.readyToPractice) return null;
	if (!teach && topic.unlockLeft > 0) return <Button size="sm" variant="outline" disabled data-testid="study-next-locked"><LockIcon className="size-3.5" /> Next topic</Button>;
	const step = teach ? { skillId: topic.skillId, type: "practice" as const } : next;
	if (!step) return null;
	const label = teach ? "Next: practice" : next?.kind === "recheck" ? "Re-check:" : "Next:";
	return (
		<Button size="sm" disabled={busy || turnRunning} onClick={() => void leave(step)} data-testid="study-next">
			<span className="max-w-56 truncate">{label} {skillName(reading, step.skillId)}</span>
		</Button>
	);
}

export function StudyBlockNavigation({ study }: { study: StudyChat }) {
	const { reading, stale, cue, busy, error, leave } = study;
	return (
		<div className="relative flex items-center gap-1">
			{reading ? (
				<div className="mr-2 flex items-center gap-2" data-testid="study-chat-readiness">
					<ReadinessRing readiness={reading.readiness} className="size-8" typical />
					<span className="hidden whitespace-nowrap text-xs leading-tight lg:block">
						<span className="block">{Math.round(reading.readiness.readyPct)}% ready</span>
						<span className="block text-muted-foreground">{Math.round(reading.readiness.inProgressPct)}% in progress</span>
					</span>
					{reading.streak > 0 && <span className="whitespace-nowrap text-xs" title={`${reading.streak}-day study streak`} data-testid="study-chat-streak">🔥 {reading.streak}<span className="hidden lg:inline">-day streak</span></span>}
					<GrowthCue cue={cue} />
					{stale && <span role="status" className="text-xs text-muted-foreground">Not updating</span>}
				</div>
			) : stale && <span role="status" className="mr-2 text-xs text-muted-foreground">Meter unavailable</span>}
			<Button variant="ghost" size="sm" disabled={busy} onClick={() => void leave()}>Back to Today</Button>
			<NextButton study={study} />
			{error && <p role="alert" className="absolute right-0 top-full z-20 mt-1 w-56 rounded-md border bg-popover p-2 text-xs text-destructive">{error}</p>}
		</div>
	);
}

/** One line under the header: what is left before the next step, and the way past it. */
export function StudyGuideBar({ study }: { study: StudyChat }) {
	const { reading, busy, turnRunning, leave } = study;
	if (!reading || reading.masteryReady) return null;
	const { topic, next } = reading;
	let message: string;
	let anyway: { label: string; step: { skillId: string; type: ActivityType } } | undefined;
	if (topic.type === "teach") {
		if (topic.readyToPractice) return null;
		message = "Answer 1 check question correctly to unlock practice.";
		anyway = { label: "I'm ready to practice", step: { skillId: topic.skillId, type: "practice" } };
	} else if (topic.unlockLeft > 0) {
		message = `${topic.unlockLeft} more correct ${topic.unlockLeft === 1 ? "answer" : "answers"} to unlock the next topic.`;
		if (next) anyway = { label: "I want to move on anyway", step: next };
	} else if (!next) {
		message = "Nothing more is due for this exam today.";
	} else return null;
	return (
		<p role="status" className="flex flex-wrap items-center justify-center gap-x-3 border-b px-4 py-1.5 text-xs text-muted-foreground" data-testid="study-guide">
			<span>{message}</span>
			{anyway && <button type="button" className="underline underline-offset-2 hover:text-foreground disabled:opacity-50" disabled={busy || turnRunning} onClick={() => void leave(anyway.step)}>{anyway.label}</button>}
		</p>
	);
}

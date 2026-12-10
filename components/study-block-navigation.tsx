"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { GrowthCue, READINESS_POLL_MS, ReadinessRing, useGrowthCue } from "@/components/study-readiness";
import { goalReadiness, type GoalProgress, type Readiness, type StudyGoal } from "@/src/core";
import { OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "@/components/opening-prompt";

/** The exam's meter beside the navigation; re-read when a turn ends and while visible. */
function ChatReadiness({ chatId, turnRunning }: { chatId: string; turnRunning: boolean }) {
	const [reading, setReading] = useState<{ goalId: string; readiness: Readiness }>();
	const [stale, setStale] = useState(false);
	const load = useCallback(async () => {
		try {
			const response = await fetch(`/api/study-goals/readiness?chatId=${encodeURIComponent(chatId)}`);
			if (!response.ok) throw new Error(String(response.status));
			const body = (await response.json()) as { goal: StudyGoal; progress: GoalProgress; dayStartHour: number } | null;
			setReading(body ? { goalId: body.goal.id, readiness: goalReadiness(body.goal, body.progress, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone, body.dayStartHour) } : undefined);
			setStale(false);
		} catch {
			setStale(true);
		}
	}, [chatId]);
	useEffect(() => { if (!turnRunning) void load(); }, [load, turnRunning]);
	useEffect(() => {
		const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, READINESS_POLL_MS);
		return () => clearInterval(timer);
	}, [load]);
	const cue = useGrowthCue(`chat:${reading?.goalId}`, reading?.readiness);
	if (!reading) return stale ? <span role="status" className="mr-2 text-xs text-muted-foreground">Meter unavailable</span> : null;
	return (
		<div className="mr-2 flex items-center gap-2" data-testid="study-chat-readiness">
			<ReadinessRing readiness={reading.readiness} className="size-8" />
			<span className="hidden whitespace-nowrap text-xs leading-tight sm:block">
				<span className="block">{Math.round(reading.readiness.readyPct)}% ready</span>
				<span className="block text-muted-foreground">{Math.round(reading.readiness.inProgressPct)}% in progress</span>
			</span>
			<GrowthCue cue={cue} />
			{stale && <span role="status" className="text-xs text-muted-foreground">Not updating</span>}
		</div>
	);
}

export function StudyBlockNavigation({ chatId, turnRunning }: { chatId: string; turnRunning: boolean }) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	async function navigate(next: boolean) {
		setBusy(true);
		setError(undefined);
		try {
			const response = await fetch("/api/study-goals/navigate", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ chatId, next, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? "Could not leave this block.");
			if (!result) {
				router.push("/study-goals");
				return;
			}
			if (result.needsOpening && !stashOpeningPrompt(result.chatId, result.openingText)) throw new Error(OPENING_PROMPT_FAILURE);
			router.push(`/chat/${result.chatId}`);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="relative flex items-center">
			<ChatReadiness chatId={chatId} turnRunning={turnRunning} />
			<Button variant="ghost" size="sm" disabled={busy} onClick={() => void navigate(false)}>Back to Today</Button>
			<Button variant="outline" size="sm" disabled={busy} onClick={() => void navigate(true)}>Next block</Button>
			{error && <p role="alert" className="absolute right-0 top-full z-20 mt-1 w-56 rounded-md border bg-popover p-2 text-xs text-destructive">{error}</p>}
		</div>
	);
}

"use client";

/** Readiness ring, status line and "What you need to know" buckets for one exam. */
import { useEffect, useState } from "react";
import { DumbbellIcon, LockIcon } from "lucide-react";
import { readinessGrowth, type Readiness, type ReadinessTopic, type TopicMedal } from "@/src/core";
import { MEDALS } from "@/components/study-mastery";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How often an open screen re-reads progress. */
export const READINESS_POLL_MS = 10_000;

export function readinessSummary(r: Readiness): string {
	return `${Math.round(r.readyPct)}% ready · ${Math.round(r.inProgressPct)}% in progress`;
}

function daysText(r: Readiness): string {
	if (r.past) return "Exam passed";
	if (r.daysLeft === null) return "No date yet";
	if (r.daysLeft === 0) return "Exam today";
	return `${r.daysLeft} ${r.daysLeft === 1 ? "day" : "days"} left`;
}

function ReadinessStatus({ readiness: r }: { readiness: Readiness }) {
	if (r.status === null) return null;
	if (r.status !== "behind") return <span className="font-medium text-success">{r.status === "ready" ? "Ready" : "On track"}</span>;
	return (
		<span className={cn("font-medium", r.severity === "red" ? "text-destructive" : "text-warning")}>
			Behind: need ~{r.needTopics} more {r.needTopics === 1 ? "topic" : "topics"} by today
		</span>
	);
}

/** Solid green = known, lighter amber = in progress, tick = where today's pace should be. */
export function ReadinessRing({ readiness: r, className }: { readiness: Readiness; className?: string }) {
	const label = `${readinessSummary(r)}${r.expectedPct === null ? "" : ` · pace today ${Math.round(r.expectedPct)}%`}`;
	const arc = (length: number, offset: number) => ({ pathLength: 100, strokeDasharray: `${length} ${100 - length}`, strokeDashoffset: -offset });
	return (
		<div className={cn("relative shrink-0", className)} role="img" aria-label={label} title={label}>
			<svg viewBox="0 0 40 40" className="size-full" fill="none" strokeWidth="4" aria-hidden="true">
				<g transform="rotate(-90 20 20)">
					<circle cx="20" cy="20" r="17" stroke="var(--muted)" />
					{r.readyPct > 0 && <circle cx="20" cy="20" r="17" stroke="var(--color-success)" {...arc(r.readyPct, 0)} />}
					{r.inProgressPct > 0 && <circle cx="20" cy="20" r="17" stroke="var(--color-warning)" strokeOpacity="0.55" {...arc(r.inProgressPct, r.readyPct)} />}
				</g>
				{r.expectedPct !== null && <line x1="20" x2="20" y1="0" y2="6" stroke="currentColor" strokeWidth="1.5" transform={`rotate(${r.expectedPct * 3.6} 20 20)`} />}
			</svg>
		</div>
	);
}

/** The last reading per surface, kept across client-side navigation so a return shows what moved. */
const lastSeen = new Map<string, Pick<Readiness, "readyPct" | "inProgressPct">>();

export function useGrowthCue(key: string, readiness: Readiness | undefined): string | null {
	const [cue, setCue] = useState<string | null>(null);
	const readyPct = readiness?.readyPct;
	const inProgressPct = readiness?.inProgressPct;
	useEffect(() => {
		if (readyPct === undefined || inProgressPct === undefined) return;
		const before = lastSeen.get(key);
		lastSeen.set(key, { readyPct, inProgressPct });
		const grown = before && readinessGrowth(before, { readyPct, inProgressPct });
		if (grown) setCue(grown);
	}, [key, readyPct, inProgressPct]);
	useEffect(() => {
		if (!cue) return;
		const timer = setTimeout(() => setCue(null), 8000);
		return () => clearTimeout(timer);
	}, [cue]);
	return cue;
}

export function GrowthCue({ cue }: { cue: string | null }) {
	return <span role="status" className="text-xs font-medium text-success" data-testid="study-readiness-cue">{cue}</span>;
}

export function ReadinessMeter({ goalId, readiness }: { goalId: string; readiness: Readiness }) {
	const cue = useGrowthCue(`goals:${goalId}`, readiness);
	return (
		<div className="flex items-center gap-4" data-testid="study-readiness">
			<div className="relative">
				<ReadinessRing readiness={readiness} className="size-28" />
				<div className="absolute inset-0 flex flex-col items-center justify-center" aria-hidden="true">
					<span className="text-2xl font-semibold">{Math.round(readiness.readyPct)}%</span>
					<span className="text-xs text-muted-foreground">ready</span>
				</div>
			</div>
			<div className="min-w-0 flex-1">
				<p className="text-base"><ReadinessStatus readiness={readiness} /></p>
				<p className="text-sm">{readinessSummary(readiness)} <GrowthCue cue={cue} /></p>
				<p className="text-xs text-muted-foreground">
					{daysText(readiness)}{readiness.expectedPct === null ? "" : ` · tick marks today's pace, ${Math.round(readiness.expectedPct)}%`}
				</p>
			</div>
		</div>
	);
}

/** One row of the goal list; jumps to the exam's card. */
export function ReadinessRow({ goalId, label, readiness }: { goalId: string; label: string; readiness: Readiness }) {
	return (
		<li>
			<a href={`#goal-${goalId}`} className="flex items-center gap-3 rounded-lg border px-3 py-2 hover:bg-muted" data-testid="study-readiness-row">
				<ReadinessRing readiness={readiness} className="size-12" />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm font-medium">{label}</span>
					<span className="block text-xs"><ReadinessStatus readiness={readiness} /></span>
					<span className="block text-xs text-muted-foreground">{readinessSummary(readiness)} · {daysText(readiness)}</span>
				</span>
			</a>
		</li>
	);
}

const BUCKETS = [
	{ key: "know", title: "Know it", chip: "bg-success" },
	{ key: "shaky", title: "Shaky", chip: "bg-warning" },
	{ key: "notStarted", title: "Not started", chip: "bg-muted-foreground/50" },
] as const;

export function KnowledgeBuckets({ readiness, locked, medals = {}, badges = [], disabled, onPractice }: { readiness: Readiness; locked: Record<string, string>; medals?: Record<string, TopicMedal>; badges?: string[]; disabled: boolean; onPractice: (skillId: string) => void }) {
	const awards = (topic: ReadinessTopic) => {
		const medal = medals[topic.skillId];
		return <>
			{medal && <span role="img" aria-label={MEDALS[medal].label} title={MEDALS[medal].label} className="mr-1">{MEDALS[medal].icon}</span>}
			{topic.name}
			{badges.includes(topic.skillId) && <span title={`${topic.name} ×3 clean`} className="ml-1.5 text-xs text-muted-foreground" data-testid="study-badge">🎯 ×3 clean</span>}
		</>;
	};
	const detail = (topic: ReadinessTopic) => [`${Math.round(topic.weight)}% of points`, topic.reopened ? "reopened" : null, topic.hint].filter(Boolean).join(" · ");
	return (
		<div className="mt-4" data-testid="study-buckets">
			<h3 className="text-sm font-medium">What you need to know</h3>
			{BUCKETS.map(({ key, title, chip }) => (
				<section key={key} aria-label={title} className="mt-2" data-testid={`study-bucket-${key}`}>
					<h4 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
						<span className={cn("size-2.5 rounded-full", chip)} aria-hidden="true" /> {title} ({readiness[key].length})
					</h4>
					<ul>
						{readiness[key].map((topic) => locked[topic.skillId] ? (
							<li key={topic.skillId} className="flex items-center gap-2 py-1" data-testid="study-locked-topic">
								<LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="Locked" />
								<span className="min-w-0 flex-1">
									<span className="block truncate text-sm text-muted-foreground">{awards(topic)}</span>
									<span className="block text-xs text-muted-foreground">{detail(topic)} · {locked[topic.skillId]}</span>
								</span>
								<button type="button" className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50" disabled={disabled} onClick={() => onPractice(topic.skillId)}>
									I want this anyway<span className="sr-only">: {topic.name}</span>
								</button>
							</li>
						) : (
							<li key={topic.skillId} className="flex items-center gap-2 py-1">
								<button type="button" className="min-w-0 flex-1 rounded px-1 text-left hover:bg-muted disabled:opacity-50" disabled={disabled}
									onClick={() => onPractice(topic.skillId)} title={`Practice ${topic.name} now`}>
									<span className="block truncate text-sm">{awards(topic)}</span>
									<span className="block text-xs text-muted-foreground">{detail(topic)}</span>
								</button>
								<Button variant="ghost" size="sm" disabled={disabled} onClick={() => onPractice(topic.skillId)} data-testid="study-practice-skill">
									<DumbbellIcon className="size-3.5" /> Practice<span className="sr-only"> {topic.name}</span>
								</Button>
							</li>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

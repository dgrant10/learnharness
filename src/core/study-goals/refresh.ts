/**
 * When the Today screen must reload without a click (pure, browser-safe):
 * when the window regains focus or becomes visible, and once when the
 * learner's logical day rolls over (4 a.m. by default).
 */
import { addDays, logicalDate, zonedEpoch } from "./time.ts";

/** Milliseconds from `now` to the start of the next logical day in `tz`. Always positive. */
export function msUntilNextLogicalDay(now: number, tz: string, startHour = 4): number {
	const next = addDays(logicalDate(now, tz, startHour), 1);
	const at = zonedEpoch(next, `${String(startHour).padStart(2, "0")}:00`, tz);
	return Math.max(1000, at - now);
}

/** setTimeout fires late or never for very long delays; wake at least this often to re-check. */
const MAX_WAIT_MS = 6 * 3_600_000;

export interface TodayRefreshTarget {
	addEventListener(type: "focus" | "visibilitychange", listener: () => void): void;
	removeEventListener(type: "focus" | "visibilitychange", listener: () => void): void;
}

export interface TodayRefreshOptions {
	refresh: () => void;
	tz: string;
	dayStartHour?: number;
	now?: () => number;
	/** The window for "focus"; the document for "visibilitychange". */
	focusTarget: TodayRefreshTarget;
	visibilityTarget: TodayRefreshTarget & { visibilityState?: string };
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

/** Starts the watchers; returns a disposer. */
export function watchTodayRefresh(options: TodayRefreshOptions): () => void {
	const { refresh, tz, dayStartHour = 4, focusTarget, visibilityTarget } = options;
	const now = options.now ?? Date.now;
	const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
	const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	let disposed = false;
	let handle: unknown;
	let day = logicalDate(now(), tz, dayStartHour);

	const arm = () => {
		if (disposed) return;
		handle = setTimer(() => {
			const today = logicalDate(now(), tz, dayStartHour);
			if (today !== day) {
				day = today;
				refresh();
			}
			arm();
		}, Math.min(msUntilNextLogicalDay(now(), tz, dayStartHour), MAX_WAIT_MS));
	};
	const onFocus = () => { day = logicalDate(now(), tz, dayStartHour); refresh(); };
	const onVisible = () => { if (visibilityTarget.visibilityState !== "hidden") onFocus(); };

	focusTarget.addEventListener("focus", onFocus);
	visibilityTarget.addEventListener("visibilitychange", onVisible);
	arm();
	return () => {
		disposed = true;
		if (handle !== undefined) clearTimer(handle);
		focusTarget.removeEventListener("focus", onFocus);
		visibilityTarget.removeEventListener("visibilitychange", onVisible);
	};
}

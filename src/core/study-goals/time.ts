/**
 * Logical-day arithmetic for Study Goals, in an explicit IANA time zone.
 *
 * Same semantics as the flashcards scheduler's dayBounds
 * (plugins/flashcards/src/scheduler.cjs): a logical day starts at
 * `startHour` (default 4 a.m.) local time, so 01:30 still belongs to the
 * previous day. Unlike that helper, the zone is a parameter rather than
 * the process zone: the server stores the learner's logical date plus tz.
 */

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

export function isLocalDate(value: string): boolean {
	const m = DATE_RE.exec(value);
	if (!m) return false;
	const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
	return d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!;
}

export function isLocalTime(value: string): boolean {
	return TIME_RE.test(value);
}

interface Parts { year: number; month: number; day: number; hour: number; minute: number; second: number }

const formatters = new Map<string, Intl.DateTimeFormat>();
function zonedParts(epoch: number, tz: string): Parts {
	let f = formatters.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: tz, hourCycle: "h23",
			year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
		});
		formatters.set(tz, f);
	}
	const out: Record<string, number> = {};
	for (const p of f.formatToParts(new Date(epoch))) if (p.type !== "literal") out[p.type] = Number(p.value);
	return { year: out.year!, month: out.month!, day: out.day!, hour: out.hour! % 24, minute: out.minute!, second: out.second! };
}

const pad = (n: number) => String(n).padStart(2, "0");

function civilDate(year: number, month: number, day: number): string {
	const d = new Date(Date.UTC(year, month - 1, day));
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** The logical date (YYYY-MM-DD) `now` falls in, in `tz`, with the rollover hour. */
export function logicalDate(now: number, tz: string, startHour = 4): string {
	if (!Number.isFinite(now)) throw new RangeError("Expected a finite epoch-millisecond timestamp");
	if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) throw new RangeError("dayStart must be an integer from 0 to 23");
	const p = zonedParts(now, tz);
	return p.hour < startHour ? civilDate(p.year, p.month, p.day - 1) : civilDate(p.year, p.month, p.day);
}

export function addDays(date: string, days: number): string {
	const m = DATE_RE.exec(date);
	if (!m) throw new RangeError(`Invalid local date: ${date}`);
	return civilDate(+m[1]!, +m[2]!, +m[3]! + days);
}

/** Whole calendar days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
	const ma = DATE_RE.exec(a), mb = DATE_RE.exec(b);
	if (!ma || !mb) throw new RangeError("Invalid local date");
	return Math.round((Date.UTC(+mb[1]!, +mb[2]! - 1, +mb[3]!) - Date.UTC(+ma[1]!, +ma[2]! - 1, +ma[3]!)) / DAY_MS);
}

/** Epoch ms of a wall-clock date/time in tz. Wall times skipped by a DST gap
 * resolve forward by the gap; repeated wall times resolve to the first.
 * A date without a time expires at the next local midnight. */
export function zonedEpoch(date: string, time: string | undefined, tz: string): number {
	const m = DATE_RE.exec(time === undefined ? addDays(date, 1) : date);
	if (!m) throw new RangeError(`Invalid local date: ${date}`);
	const t = time ? TIME_RE.exec(time) : null;
	if (time && !t) throw new RangeError(`Invalid local time: ${time}`);
	const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, t ? +t[1]! : 0, t ? +t[2]! : 0);
	const local = (epoch: number) => {
		const p = zonedParts(epoch, tz);
		return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	};
	// Probe both sides of the transition. A repeated time has two exact
	// matches. A skipped time uses the offset from before the gap.
	const candidates = [wall - DAY_MS, wall, wall + DAY_MS].map((probe) => wall - (local(probe) - probe));
	return candidates.sort((a, b) => a - b).find((epoch) => local(epoch) === wall)
		?? candidates.filter((epoch) => local(epoch) > wall).sort((a, b) => a - b)[0]
		?? candidates[0]!;
}

/** The wall-clock date and HH:MM of an instant in tz. */
export function zonedDateTime(epoch: number, tz: string): { date: string; time: string } {
	const p = zonedParts(epoch, tz);
	return { date: civilDate(p.year, p.month, p.day), time: `${pad(p.hour)}:${pad(p.minute)}` };
}

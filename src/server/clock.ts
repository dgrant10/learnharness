/**
 * The server's clock. Tests may pin it with LH_NOW (epoch ms or an ISO
 * string with an offset); the override is ignored outside NODE_ENV=test, so
 * a stray variable can never move a real profile's day.
 */
export function serverNow(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.LH_NOW?.trim();
	if (env.NODE_ENV === "test" && raw) {
		const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
		if (Number.isFinite(ms)) return ms;
	}
	return Date.now();
}

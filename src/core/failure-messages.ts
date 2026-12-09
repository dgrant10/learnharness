/**
 * Short, learner-facing messages for the failures that matter to a learner:
 * a timeout, a rate limit, a network drop, a rejected key. Pure and
 * browser-safe. The message never repeats provider detail (URLs, request ids,
 * response bodies, key fragments): classification reads the error, the text
 * shown is one of these fixed strings.
 */

export type FailureKind = "timeout" | "rate-limit" | "network" | "auth" | "forbidden" | "save";

export const FAILURE_MESSAGES: Record<FailureKind, string> = {
	timeout: "The request timed out. Try again.",
	"rate-limit": "The model is rate-limited right now. Wait a minute and try again.",
	network: "Couldn't reach the model. Check your connection and try again.",
	auth: "The API key was rejected. Check it in Settings.",
	forbidden: "The provider refused the request. Check your key and its permissions in Settings.",
	save: "Couldn't save your work. Try again.",
};

/** HTTP status each kind maps to when it surfaces as an API response. */
export const FAILURE_STATUS: Record<FailureKind, number> = { timeout: 504, "rate-limit": 429, network: 502, auth: 401, forbidden: 403, save: 500 };

const TIMEOUT = /\b(timed?[ -]?out|timeout|TimeoutError|ETIMEDOUT|ESOCKETTIMEDOUT|deadline exceeded|UND_ERR_(HEADERS|BODY|CONNECT)_TIMEOUT)\b/i;
const RATE_LIMIT = /\b(429|rate[ -]?limit(ed)?|too many requests|quota exceeded|resource[_ ]exhausted|overloaded)\b/i;
const AUTH = /\b(401|unauthori[sz]ed|invalid[ _-]?(x-)?api[ _-]?key|incorrect api key|authentication|invalid[_ ]credentials)\b/i;
const FORBIDDEN = /\b(403|forbidden|permission[_ ]denied)\b/i;
/** A failure writing the learner's own data to disk, whatever the underlying code says. Checked first so a
 *  slow or timed-out local write never reads as a provider timeout. */
const SAVE_CODE = /\b(ENOSPC|EDQUOT|EROFS|EACCES|EPERM|EBUSY|EIO|EMFILE|ENFILE)\b/;
const SAVE_TEXT = /\b(no space left|disk full|could not save|couldn't save|failed to (save|write|persist)|(save|write|persist)\w* failed|damaged store)\b/i;
const NETWORK = /\b(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|fetch failed|network|socket hang up|other side closed|premature close|terminated|stream (ended|closed|dropped)|connection (closed|reset|lost|error)|UND_ERR_(SOCKET|CLOSED))\b/i;

function fieldsOf(error: unknown): { text: string; status?: number } {
	if (typeof error === "string") return { text: error };
	if (error && typeof error === "object") {
		const e = error as { name?: unknown; message?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown };
		const status = [e.status, e.statusCode].find((v): v is number => typeof v === "number");
		const cause = e.cause && typeof e.cause === "object" ? fieldsOf(e.cause).text : "";
		const text = [e.name, e.code, e.message, cause].filter((v): v is string => typeof v === "string").join(" ");
		return status === undefined ? { text } : { text, status };
	}
	return { text: "" };
}

/** The failure kind an error belongs to, or null when it is none of the four. */
export function classifyFailure(error: unknown): FailureKind | null {
	const { text, status } = fieldsOf(error);
	if (SAVE_CODE.test(text) || SAVE_TEXT.test(text)) return "save";
	if (status === 429) return "rate-limit";
	if (status === 401) return "auth";
	if (status === 403) return "forbidden";
	if (status === 408 || status === 504) return "timeout";
	if (TIMEOUT.test(text)) return "timeout";
	if (RATE_LIMIT.test(text)) return "rate-limit";
	if (AUTH.test(text)) return "auth";
	if (FORBIDDEN.test(text)) return "forbidden";
	if (NETWORK.test(text)) return "network";
	return null;
}

/** The fixed learner-facing message for an error, or null when it is not a classified failure. */
export function failureMessage(error: unknown): string | null {
	const kind = classifyFailure(error);
	return kind ? FAILURE_MESSAGES[kind] : null;
}

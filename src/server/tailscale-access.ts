import { readFileSync } from "node:fs";
import { isIP } from "node:net";

/** Only enable behind Tailscale Serve on a loopback-only listener. Serve
 * replaces identity and forwarding headers before talking to Next. Next
 * fills in missing forwarding headers for direct HTTP connections. */
export function tailscaleRequestRefusal(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	if (env.LH_TAILSCALE_ACCESS !== "1") return;

	const login = headers.get("tailscale-user-login");
	const address = headers.get("x-forwarded-for") ?? "";
	const protocol = headers.get("x-forwarded-proto");
	if (headers.has("tailscale-funnel-request")) {
		return "LearnHarness requires private Tailscale Serve access.";
	}
	if (login === null && protocol === "http" &&
		(address === "127.0.0.1" || address === "::ffff:127.0.0.1")) return;
	if (!login || protocol !== "https" || isIP(address) === 0) {
		return "LearnHarness requires a Tailscale user login via HTTPS Serve.";
	}

	try {
		const logins: unknown = JSON.parse(readFileSync(env.LH_TAILSCALE_ALLOWLIST ?? "", "utf8"));
		if (!Array.isArray(logins) || logins.length === 0 ||
			!logins.every((entry) => typeof entry === "string" && /^[\x21-\x7e]+$/.test(entry) && !entry.includes(","))) {
			return "The LearnHarness Tailscale allowlist is invalid.";
		}
		if (logins.includes(login)) return;
	} catch {
		return "The LearnHarness Tailscale allowlist could not be loaded.";
	}
	return "This Tailscale user is not allowed to access LearnHarness.";
}

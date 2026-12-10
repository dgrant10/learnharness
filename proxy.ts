import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "./src/server/desktop-access.ts";
import { isTailscaleRequest, tailscaleRequestRefusal, tailscaleScopeRefusal } from "./src/server/tailscale-access.ts";

/** Protects API methods, including SSE and spending/settings routes. The one
 * streamed document route enforces the identical all-method request policy
 * inside its handler, avoiding Next's silently truncated Proxy body clone.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability. */
export function proxy(request: NextRequest) {
	const path = request.nextUrl.pathname;
	const refusal = path === "/api" || path.startsWith("/api/")
		? apiRequestRefusal(request)
		: tailscaleRequestRefusal(request.headers) ??
			(isTailscaleRequest(request.headers) ? tailscaleScopeRefusal(request) : undefined);
	if (refusal) {
		return NextResponse.json(
			{ error: refusal },
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.next();
}

export const config = {
	// Keep /api itself covered; exempt only the exact streamed endpoint, not
	// the documents subtree or other plugin routes. Must remain static literals.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$).*)",
		// Serve always supplies this header. Local page and asset traffic
		// keeps its existing path through Next, without Proxy cloning.
		{
			source: "/((?!api(?:/|$)).*)",
			has: [{ type: "header", key: "x-forwarded-proto", value: "https" }],
		},
	],
};

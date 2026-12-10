import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "../proxy.ts";
import { apiRequestRefusal } from "../src/server/desktop-access.ts";
import { tailscaleRequestRefusal, tailscaleScopeRefusal, warnIfTailscaleAccessDisabled } from "../src/server/tailscale-access.ts";

test("Tailscale access is opt-in", () => {
	assert.equal(tailscaleRequestRefusal(new Headers(), {}), undefined);
});

test("Proxy matches Serve pages and leaves the streamed document route in charge of its own access check", () => {
	const matches = (path: string) => unstable_doesMiddlewareMatch({
		config,
		nextConfig: {},
		url: `https://mac.example.ts.net${path}`,
		headers: { "x-forwarded-proto": "https" },
	});
	assert.equal(matches("/"), true);
	assert.equal(matches("/study-goals"), true);
	assert.equal(matches("/api/study-goals"), true);
	assert.equal(matches("/api/plugins/test/documents/markdown"), false);
});

test("Serve identity and the direct IPv4 loopback exception", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "lh-tailnet-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const allowlist = join(dir, "logins.json");
	const env = {
		LH_TAILSCALE_ACCESS: "1",
		LH_TAILSCALE_ALLOWLIST: allowlist,
		LH_ALLOWED_HOSTS: "mac.example.ts.net",
	};
	writeFileSync(allowlist, JSON.stringify(["learner@example.com"]));
	const direct = { "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "http" };
	const served = { "x-forwarded-for": "100.100.0.7", "x-forwarded-proto": "https" };
	const learner = { "tailscale-user-login": "learner@example.com" };
	const check = (headers: Record<string, string>) => tailscaleRequestRefusal(new Headers(headers), env);

	assert.equal(check(direct), undefined);
	assert.equal(check({ ...direct, "x-forwarded-for": "::ffff:127.0.0.1" }), undefined);
	assert.equal(check({ ...served, ...learner }), undefined);
	assert.match(check(served) ?? "", /requires a Tailscale user login/);
	assert.match(check({ ...served, "x-forwarded-for": "127.0.0.1" }) ?? "", /requires a Tailscale user login/);
	assert.match(check({ ...direct, "x-forwarded-for": "127.0.0.10" }) ?? "", /requires a Tailscale user login/);
	assert.match(check({ ...direct, ...learner }) ?? "", /requires a Tailscale user login/);
	assert.match(check({ ...served, "tailscale-user-login": "" }) ?? "", /requires a Tailscale user login/);
	assert.match(check({ ...served, "tailscale-user-login": "other@example.com" }) ?? "", /not allowed/);
	assert.match(check({ ...served, "tailscale-user-login": "learner@example.com, other@example.com" }) ?? "", /not allowed/);
	assert.match(check({ ...served, ...learner, "tailscale-funnel-request": "true" }) ?? "", /private Tailscale Serve/);

	const remoteRequest = new Request("https://mac.example.ts.net/api/study-goals", {
		method: "GET",
		headers: { ...served, ...learner },
	});
	assert.equal(apiRequestRefusal(remoteRequest, env), undefined);
	assert.match(apiRequestRefusal(remoteRequest, { ...env, LH_ALLOWED_HOSTS: "" }) ?? "", /host name is not allowed/);
	assert.match(apiRequestRefusal(remoteRequest, { ...env, LH_DESKTOP_SERVER: "1" }) ?? "", /trusted LearnHarness window/);

	for (const [method, path] of [
		["GET", "/api/study-goals"],
		["POST", "/api/study-goals/launch"],
		["POST", "/api/study-goals/skip"],
		["POST", "/api/study-goals/navigate"],
		["POST", "/api/study-goals/rehearsal"],
		["POST", "/api/chat"],
		["GET", "/api/chats/chat_abc"],
		["GET", "/api/chats/chat_abc/stream"],
	]) {
		assert.equal(apiRequestRefusal(new Request(`https://mac.example.ts.net${path}`, {
			method, headers: { ...served, ...learner },
		}), env), undefined, `${method} ${path}`);
	}
	for (const [method, path] of [
		["GET", "/api/settings"], ["GET", "/api/keys"], ["POST", "/api/keys"],
		["POST", "/api/custom-provider"], ["POST", "/api/plugins/example/call"],
		["POST", "/api/plugins/example/documents/markdown"], ["GET", "/api/stt/token"],
		["PUT", "/api/study-goals"], ["POST", "/api/study-goals/sources"],
		["GET", "/api/chats"], ["DELETE", "/api/chats/chat_abc"], ["HEAD", "/api/chats/chat_abc/stream"],
		["GET", "/api/chats/chat_abc/snapshots"], ["OPTIONS", "/api/chat"],
	]) {
		const remote = new Request(`https://mac.example.ts.net${path}`, { method, headers: { ...served, ...learner } });
		const local = new Request(`http://127.0.0.1${path}`, { method, headers: direct });
		assert.match(apiRequestRefusal(remote, env) ?? "", /limited to the LearnHarness iOS API/, `${method} ${path}`);
		assert.equal(apiRequestRefusal(local, env), undefined, `${method} ${path}`);
	}
	for (const path of ["/", "/favicon.ico", "/_next/static/example.js", "/chat/chat_abc"]) {
		assert.match(tailscaleScopeRefusal(new Request(`https://mac.example.ts.net${path}`)) ?? "", /limited to/);
	}

	writeFileSync(allowlist, '{"logins":["learner@example.com"]}');
	assert.match(check({ ...served, ...learner }) ?? "", /allowlist is invalid/);
	rmSync(allowlist);
	assert.match(check({ ...served, ...learner }) ?? "", /allowlist could not be loaded/);
	assert.equal(check(direct), undefined);
});

test("Proxy returns 403 for owner-only API routes, web pages and public assets over Serve", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "lh-tailnet-proxy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const allowlist = join(dir, "logins.json");
	writeFileSync(allowlist, '["learner@example.com"]');
	const env = { LH_TAILSCALE_ACCESS: "1", LH_TAILSCALE_ALLOWLIST: allowlist, LH_ALLOWED_HOSTS: "mac.example.ts.net" };
	for (const [key, value] of Object.entries(env)) {
		const previous = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
	const headers = { "x-forwarded-for": "100.100.0.7", "x-forwarded-proto": "https", "tailscale-user-login": "learner@example.com" };
	for (const [method, path] of [
		["GET", "/api/settings"], ["GET", "/api/keys"], ["POST", "/api/custom-provider"],
		["POST", "/api/plugins/example/call"], ["GET", "/api/stt/token"], ["GET", "/"], ["GET", "/favicon.ico"],
	]) {
		const response = proxy(new NextRequest(`https://mac.example.ts.net${path}`, { method, headers }));
		assert.equal(response.status, 403, `${method} ${path}`);
		assert.deepEqual(await response.json(), { error: "Tailscale access is limited to the LearnHarness iOS API." });
	}
});

test("startup warns when a Serve allowlist is configured but the gate is off", () => {
	const warnings: string[] = [];
	const warn = (message: string) => warnings.push(message);
	warnIfTailscaleAccessDisabled({}, warn);
	warnIfTailscaleAccessDisabled({ LH_TAILSCALE_ALLOWLIST: "/private/allowlist", LH_TAILSCALE_ACCESS: "1" }, warn);
	warnIfTailscaleAccessDisabled({ LH_TAILSCALE_ALLOWLIST: "/private/allowlist", LH_TAILSCALE_ACCESS: "true" }, warn);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0] ?? "", /LH_TAILSCALE_ACCESS is not 1/);
	assert.doesNotMatch(warnings[0] ?? "", /\/private/);
});

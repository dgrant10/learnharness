import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config } from "../proxy.ts";
import { apiRequestRefusal } from "../src/server/desktop-access.ts";
import { tailscaleRequestRefusal } from "../src/server/tailscale-access.ts";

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
		method: "POST",
		headers: { ...served, ...learner },
	});
	assert.equal(apiRequestRefusal(remoteRequest, env), undefined);
	assert.match(apiRequestRefusal(remoteRequest, { ...env, LH_ALLOWED_HOSTS: "" }) ?? "", /host name is not allowed/);
	assert.match(apiRequestRefusal(remoteRequest, { ...env, LH_DESKTOP_SERVER: "1" }) ?? "", /trusted LearnHarness window/);

	writeFileSync(allowlist, '{"logins":["learner@example.com"]}');
	assert.match(check({ ...served, ...learner }) ?? "", /allowlist is invalid/);
	rmSync(allowlist);
	assert.match(check({ ...served, ...learner }) ?? "", /allowlist could not be loaded/);
	assert.equal(check(direct), undefined);
});

/** Run with node scripts/smoke-study-goals.mjs after npm run plugins:setup. */
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startOwnedNextSmoke } from "./lib/owned-smoke-lifetime.mjs";
import { probeEnv } from "./smoke-demo-runtime.mjs";

const cwd = path.resolve(import.meta.dirname, "..");
const bytes = await fs.readFile(path.join(cwd, "tests/fixtures/study-goals/act301-final.md"));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), "lh-study-goals-smoke-"));
const model = "study-goals-fixture";
const tz = "America/Denver";
const requests = [];
let proposal;

function replyWithTool(name, args) {
	return { tool_calls: [{ index: 0, id: "call_" + name, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

async function respond(req, res) {
	if (req.method === "GET" && req.url === "/v1/models") {
		res.setHeader("content-type", "application/json");
		res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }));
		return;
	}
	assert.equal(req.method, "POST");
	assert.equal(req.url, "/v1/chat/completions");
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	const input = JSON.parse(Buffer.concat(chunks));
	assert.equal(input.model, model);
	const tools = input.tools?.map(tool => tool.function.name) ?? [];
	const last = input.messages.at(-1);
	let delta;
	if (tools.includes("submit_exam_proposal")) {
		delta = replyWithTool("submit_exam_proposal", proposal);
		requests.push("proposal");
	} else if (last.role === "tool") {
		delta = { content: "Practice complete." };
	} else if (JSON.stringify(last.content).includes("Net present value")) {
		assert.ok(tools.includes("conclude"));
		delta = replyWithTool("conclude", { outcome: "solved", verdict: "Correct.", rung: null, missClass: null, retest: false });
		requests.push("conclude");
	} else {
		assert.ok(tools.includes("problem"));
		delta = replyWithTool("problem", { statement: "What does NPV stand for?", mode: "recall", modelSolution: "Net present value." });
		requests.push("problem");
	}
	res.writeHead(200, { "content-type": "text/event-stream" });
	const send = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
		id: "chatcmpl-study", object: "chat.completion.chunk", model, created: 1,
		choices: [{ index: 0, delta, finish_reason }],
	}) + "\n\n");
	send({ role: "assistant" });
	send(delta);
	send({}, delta.tool_calls ? "tool_calls" : "stop");
	res.end("data: [DONE]\n\n");
}

const provider = http.createServer((req, res) => {
	respond(req, res).catch(error => {
		console.error(error);
		res.statusCode = 400;
		res.end("Unexpected fixture request");
	});
});
const env = { ...probeEnv(process.env, profile), NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1" };
let server;
let logs = "";
async function boot() {
	logs = "";
	server = await startOwnedNextSmoke({ profile, cwd, env, mode: "dev" });
	const capture = chunk => { logs = (logs + chunk).slice(-16000); };
	server.child.stdout.on("data", capture);
	server.child.stderr.on("data", capture);
	for (let remaining = 300; remaining > 0; remaining--) {
		if (logs.includes("Ready in")) return;
		if (server.child.exitCode !== null || server.child.signalCode !== null) break;
		await delay(200);
	}
	throw new Error("Study Goals smoke server failed to start");
}

async function request(route, options = {}) {
	const { origin } = server;
	const { method = "GET", json, body, headers } = options;
	const response = await fetch(origin + route, {
		method, body: json === undefined ? body : JSON.stringify(json),
		headers: { origin, "sec-fetch-site": "same-origin", ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers },
		signal: AbortSignal.timeout(120000),
	});
	const raw = await response.text();
	assert.ok(response.ok, `${method} ${route}: ${response.status} ${raw.slice(0, 1000)}`);
	return { data: raw ? JSON.parse(raw) : null, headers: response.headers };
}

async function turn(chatId, input, expectedTool) {
	await request("/api/chat", { method: "POST", json: { chatId, input } });
	for (let remaining = 150; remaining > 0; remaining--) {
		const { data: chat } = await request(`/api/chats/${chatId}`);
		if (!chat.turnInFlight) {
			assert.ok(!chat.turnError, JSON.stringify(chat.turnError));
			assert.ok(chat.messages.some(message => message.role === "toolResult" && message.toolName === expectedTool && !message.isError), JSON.stringify(chat.messages.slice(-3)));
			return;
		}
		await delay(200);
	}
	throw new Error(`Practice turn did not finish: ${expectedTool}`);
}

try {
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	const preload = path.join(profile, "offline.mjs");
	await fs.writeFile(preload, `const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const url = new URL(input instanceof Request ? input.url : input);
	if (url.hostname !== "127.0.0.1") throw new Error("External fetch in offline smoke: " + url.origin);
	return originalFetch(input, init);
};\n`);
	env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`;
	await boot();
	const { headers } = await request("/api/custom-provider");
	await request("/api/custom-provider", {
		method: "POST", headers: { "if-match": headers.get("etag") },
		json: { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, authMode: "keyless" },
	});
	const slot = { model: { provider: "custom", id: model } };
	await request("/api/settings/models", { method: "PUT", json: { strong: slot, cheap: slot } });

	const form = new FormData();
	form.append("files", new File([bytes], "act301-final.md"));
	const { data: intake } = await request("/api/study-goals/import", { method: "POST", body: form });
	assert.equal(intake.sources.length, 1);
	const sourceId = intake.sources[0].id;
	const evidence = [{ sourceId, quote: "including Excel functions (NPV, IRR, PMT)" }];
	proposal = {
		title: "ACT 301 Final Exam", course: "ACT 301",
		date: { value: "2026-12-14", evidence: [{ sourceId, quote: "December 14, 2026" }] },
		format: { description: "Multiple choice", parts: [{ label: "Multiple choice", points: 75, itemCount: 25, itemType: "multiple-choice", evidence }] },
		skills: [{ key: "excel", name: "Excel functions", weight: 100, partLabels: ["Multiple choice"], evidence }],
	};
	const { data: { record } } = await request("/api/study-goals/proposals", { method: "POST", json: { sourceIds: [sourceId] } });
	const { data: { goal } } = await request("/api/study-goals/goals", {
		method: "POST",
		json: { ...record.proposal, proposalKey: record.key, deadline: { date: record.proposal.date.value, tz } },
	});
	const launch = { method: "POST", json: { goalId: goal.id, skillId: goal.skills[0].id, type: "practice", tz } };
	const { data: block } = await request("/api/study-goals/launch", launch);
	assert.equal(block.activity.type, "practice");
	await turn(block.chatId, { type: "text", text: block.openingText }, "problem");
	await turn(block.chatId, { type: "thinking", problemCallId: "call_problem", text: "Net present value." }, "conclude");
	assert.deepEqual(requests, ["proposal", "problem", "conclude"]);
	const evidencePath = path.join(env.LH_DATA_DIR, "study-goals", "evidence.json");
	const before = JSON.parse(await fs.readFile(evidencePath, "utf8"));
	assert.equal(before.evidence.length, 1);
	assert.equal(before.evidence[0].outcome, "solved");
	assert.equal(before.evidence[0].firstAttempt, true);
	await server.stop();
	await boot();
	assert.deepEqual(JSON.parse(await fs.readFile(evidencePath, "utf8")), before);
	const { data: today } = await request(`/api/study-goals?tz=${encodeURIComponent(tz)}`);
	assert.equal(today.progress.find(progress => progress.goalId === goal.id).skills[0].attempts, 1);
	assert.equal((await request("/api/study-goals/launch", launch)).data.chatId, block.chatId);
	assert.deepEqual(JSON.parse(await fs.readFile(evidencePath, "utf8")), before);
	console.log("Study Goals smoke passed: import, proposal, confirm, practice and evidence after restart.");
} catch (error) {
	console.error(logs);
	throw error;
} finally {
	try { await server?.stop(); }
	finally {
		provider.closeAllConnections();
		await new Promise(resolve => provider.close(resolve));
		await fs.rm(profile, { recursive: true, force: true });
	}
}

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
  CanvasAuthExpiredError,
  CanvasClient,
  extractCsrfTokenFromCookie,
  loadConfig,
  parseCookieOrCurlInput,
  saveConfig,
  toPublicAuthStatus,
} from "../src/canvas/client.ts";
import { syncExamBundle } from "../src/canvas/exam-bundle.ts";
import type { CanvasPluginState, SyncExamResult } from "../src/shared/contracts.ts";

function withTempEnv(t: test.TestContext): { root: string; configFile: string; dataDir: string; archiveDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-backend-"));
  const configFile = path.join(root, "config", "config.json");
  const dataDir = path.join(root, "plugin-data");
  const archiveDir = path.join(root, "archive");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });

  const prevConfig = process.env.CSU_CANVAS_CONFIG_FILE;
  process.env.CSU_CANVAS_CONFIG_FILE = configFile;
  t.after(() => {
    if (prevConfig === undefined) delete process.env.CSU_CANVAS_CONFIG_FILE;
    else process.env.CSU_CANVAS_CONFIG_FILE = prevConfig;
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, configFile, dataDir, archiveDir };
}

test("parseCookieOrCurlInput, CSRF extraction, and config persistence mask secrets", (t) => {
  const { configFile } = withTempEnv(t);

  const curl = `curl 'https://colostate.instructure.com/api/v1/courses' -H 'Cookie: canvas_session=secret_sess_123; _csrf_token=tok%2Babc'`;
  const parsed = parseCookieOrCurlInput(curl);
  assert.equal(parsed.detectedUrl, "https://colostate.instructure.com");
  assert.equal(parsed.cookie, "canvas_session=secret_sess_123; _csrf_token=tok%2Babc");
  assert.equal(extractCsrfTokenFromCookie(parsed.cookie), "tok+abc");

  const saved = saveConfig({ curlCommand: curl, configFile });
  assert.equal(saved.authenticated, true);
  assert.equal(saved.authMode, "cookie");
  const mode = fs.statSync(configFile).mode & 0o777;
  assert.equal(mode, 0o600);

  const publicAuth = toPublicAuthStatus(loadConfig(configFile), { userName: "Ada Lovelace" });
  const serialized = JSON.stringify(publicAuth);
  assert.ok(!serialized.includes("secret_sess_123"));
  assert.ok(!serialized.includes("tok%2Babc"));
  assert.equal(publicAuth.userName, "Ada Lovelace");
});

test("CanvasClient strips while(1);, follows RFC 5988 next links, retries 429/5xx, and raises CanvasAuthExpiredError", async (t) => {
  withTempEnv(t);

  let page1Hits = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("page=2")) {
      return new Response('while(1);[{"id":2,"name":"Course B"}]', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("courses")) {
      page1Hits += 1;
      if (page1Hits === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      }
      return new Response('while(1);[{"id":1,"name":"Course A"}]', {
        status: 200,
        headers: {
          "content-type": "application/json",
          link: '<https://colostate.instructure.com/api/v1/courses?page=2>; rel="next"',
        },
      });
    }
    if (url.includes("expired-401")) {
      return new Response("unauthorized", { status: 401 });
    }
    if (url.includes("sso-html")) {
      return new Response("<html><title>CSU WebLogin</title></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("{}", { status: 404 });
  };

  const client = new CanvasClient({
    baseUrl: "https://colostate.instructure.com",
    cookie: "canvas_session=abc; _csrf_token=xyz",
    fetchImpl: mockFetch,
    retryBaseDelayMs: 1,
  });

  const courses = await client.getPaginated<{ id: number; name: string }>("courses");
  assert.equal(page1Hits, 2);
  assert.deepEqual(
    courses.map((c) => c.id),
    [1, 2],
  );

  await assert.rejects(() => client.requestJson("expired-401"), CanvasAuthExpiredError);
  await assert.rejects(() => client.requestJson("sso-html"), CanvasAuthExpiredError);
});

test("syncExamBundle falls back to offline _raw snapshot and generates EXAM_BRIEF.md + exam-manifest.json", async (t) => {
  const { archiveDir } = withTempEnv(t);
  const courseDir = path.join(archiveDir, "Courses", "Fall 2026 - CS 314 - Software Engineering");
  const rawDir = path.join(courseDir, "_raw");
  const filesDir = path.join(courseDir, "Files");
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(filesDir, { recursive: true });

  fs.writeFileSync(
    path.join(rawDir, "course.json"),
    JSON.stringify({ id: 77, name: "Software Engineering", course_code: "CS 314", term: { name: "Fall 2026" } }),
  );
  fs.writeFileSync(
    path.join(rawDir, "assignments.json"),
    JSON.stringify([
      {
        id: 700,
        name: "Midterm Exam",
        due_at: "2026-10-18T23:59:00Z",
        points_possible: 100,
        description: "Covers Module 1 and Module 2.",
      },
    ]),
  );
  fs.writeFileSync(
    path.join(rawDir, "modules.json"),
    JSON.stringify([{ id: 1, name: "Module 1: Testing", position: 1, items: [] }]),
  );
  fs.writeFileSync(
    path.join(rawDir, "files.json"),
    JSON.stringify([{ id: 901, display_name: "testing-checklist.csv", updated_at: "2026-10-05T00:00:00Z" }]),
  );
  fs.writeFileSync(path.join(filesDir, "testing-checklist.csv"), "Topic,Priority\nUnit Tests,High\n");

  const result = await syncExamBundle(null, {
    course: "CS 314",
    examQuery: "Midterm",
    archiveDir,
    offline: true,
  });

  assert.equal(result.offlineUsed, true);
  assert.equal(result.exam.slug, "midterm-exam");
  assert.equal(result.filesConverted, 1);
  assert.ok(fs.existsSync(result.briefPath));
  assert.ok(fs.existsSync(result.manifestPath));
  assert.ok(fs.existsSync(path.join(filesDir, "testing-checklist.csv.md")));
  assert.match(fs.readFileSync(result.briefPath, "utf8"), /# Exam Brief: Midterm Exam/);
});

test("backend activate wires RPC handlers, instructions, tools, and security guards", async (t) => {
  const { dataDir, archiveDir } = withTempEnv(t);

  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url.startsWith("/api/v1/users/self/profile")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('while(1);{"id":1,"name":"Test Student","login_id":"tstudent"}');
      return;
    }
    if (url.startsWith("/api/v1/courses/55/assignments")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        'while(1);[{"id":88,"name":"Exam 1","due_at":"2026-10-01T23:59:00Z","points_possible":100,"description":"Covers Module 1"}]',
      );
      return;
    }
    if (url.startsWith("/api/v1/courses/55/modules")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('while(1);[{"id":5,"name":"Module 1: Foundations","position":1,"items":[]}]');
      return;
    }
    if (url.startsWith("/api/v1/courses/55/files")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('while(1);[{"id":12,"display_name":"review.csv","updated_at":"2026-09-20T00:00:00Z","url":"http://' + req.headers.host + '/files/12/download"}]');
      return;
    }
    if (url.startsWith("/api/v1/courses/55/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("while(1);[]");
      return;
    }
    if (url.startsWith("/api/v1/calendar_events")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("while(1);[]");
      return;
    }
    if (url.startsWith("/api/v1/courses")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        'while(1);[{"id":55,"name":"Systems","course_code":"CS 356","term":{"name":"Fall 2026"}}]',
      );
      return;
    }
    if (url.startsWith("/files/12/download")) {
      res.writeHead(200, { "content-type": "text/csv" });
      res.end("Concept,Weight\nSockets,40%\n");
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
  const emitted: Array<{ topic: string; data: unknown }> = [];
  const registeredInstructions: Array<{ agents: string[]; text: string }> = [];
  const toolFactories: Array<{ agents: string[]; create: (ctx: PluginToolContext) => unknown[] }> = [];
  const controller = new AbortController();

  const mockCtx = {
    manifest: {
      apiVersion: 1,
      id: "canvas-study",
      name: "Canvas Study",
      version: "0.1.0",
      minAppVersion: "0.7.0",
    },
    directory: dataDir,
    dataDirectory: dataDir,
    signal: controller.signal,
    cleanup() {},
    handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    registerInstructions(contribution: { agents: string[]; text: string }) {
      registeredInstructions.push(contribution);
      return () => {};
    },
    registerTools(contribution: { agents: string[]; create: (ctx: PluginToolContext) => unknown[] }) {
      toolFactories.push(contribution);
      return () => {};
    },
    events: {
      on() {
        return () => {};
      },
      emit(topic: string, data?: unknown) {
        emitted.push({ topic, data });
      },
    },
  } as unknown as PluginBackendContext;

  const cleanup = activate(mockCtx);

  assert.equal(registeredInstructions.length, 1);
  assert.deepEqual(registeredInstructions[0]!.agents, ["prober", "teacher", "practice"]);
  assert.equal(toolFactories.length, 1);

  const tools = toolFactories[0]!.create({ chatId: "chat-1", agent: "teacher" }) as Array<{
    name: string;
    execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }>;
  }>;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["canvas_status", "canvas_list_courses", "canvas_inspect_course", "canvas_sync_exam"],
  );

  for (const op of [
    "get-state",
    "save-settings",
    "login-chrome",
    "configure-curl",
    "list-courses",
    "detect-exams",
    "sync-exam",
    "read-brief",
  ]) {
    assert.ok(handlers.has(op), `expected handler ${op}`);
  }

  const savedState = (await handlers.get("save-settings")!({
    baseUrl,
    archiveDir,
    includeCompletedTerms: true,
    maxFileSizeMb: 100,
    autoRefreshHours: 12,
  })) as CanvasPluginState;
  assert.equal(savedState.settings.baseUrl, baseUrl);
  assert.equal(savedState.settings.archiveDir, archiveDir);
  assert.equal(savedState.settings.maxFileSizeMb, 100);

  const authedState = (await handlers.get("configure-curl")!({
    input: "canvas_session=live_cookie_abc; _csrf_token=xyz",
  })) as CanvasPluginState;
  assert.equal(authedState.auth.authenticated, true);
  assert.equal(authedState.auth.userName, "Test Student");
  assert.ok(!JSON.stringify(authedState).includes("live_cookie_abc"));

  const coursesState = (await handlers.get("list-courses")!({ refresh: true })) as CanvasPluginState;
  assert.equal(coursesState.courses.length, 1);
  assert.equal(coursesState.courses[0]!.courseCode, "CS 356");

  const examsState = (await handlers.get("detect-exams")!({ courseId: 55 })) as CanvasPluginState;
  assert.equal(examsState.examsByCourse["55"]?.length, 1);
  assert.equal(examsState.examsByCourse["55"]![0]!.title, "Exam 1");

  const syncOut = (await handlers.get("sync-exam")!({
    course: 55,
    examQuery: "Exam 1",
  })) as { state: CanvasPluginState; result: SyncExamResult };
  assert.equal(syncOut.result.filesDownloaded, 1);
  assert.equal(syncOut.result.filesConverted, 1);
  assert.ok(emitted.some((e) => e.topic === "sync-progress"));
  assert.ok(emitted.some((e) => e.topic === "state-changed"));

  const brief = (await handlers.get("read-brief")!({
    briefPath: syncOut.result.briefPath,
  })) as { content: string };
  assert.match(brief.content, /# Exam Brief: Exam 1/);

  await assert.rejects(
    () => handlers.get("read-brief")!({ briefPath: path.join(archiveDir, "..", "escape.md") }) as Promise<unknown>,
    /Access denied/,
  );

  const syncTool = tools.find((x) => x.name === "canvas_sync_exam")!;
  const toolRes = await syncTool.execute("tc-1", { course: "CS 356", examQuery: "Exam 1" });
  assert.match(toolRes.content[0]!.text, /Synced "Exam 1"/);
  assert.equal((toolRes.details as SyncExamResult).exam.slug, "exam-1");

  // Model-facing tool output carries no grades, scores or raw auth error text.
  for (const name of ["canvas_status", "canvas_list_courses", "canvas_inspect_course"]) {
    const tool = tools.find((x) => x.name === name)!;
    const out = await tool.execute(`tc-${name}`, name === "canvas_inspect_course" ? { course: 55 } : {});
    const serialized = JSON.stringify(out);
    assert.ok(!/currentScore|currentGrade|"error"|loginId/.test(serialized), `${name}: ${serialized.slice(0, 300)}`);
  }

  cleanup();
  assert.equal(handlers.size, 0);
});


/** A fetch that never answers until its signal aborts, like a stalled Canvas host. */
const hangingFetch: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
});

function client(fetchImpl: typeof fetch, requestTimeoutMs = 40) {
  return new CanvasClient({ baseUrl: "https://canvas.example.edu", token: "t", fetchImpl, maxRetries: 0, requestTimeoutMs });
}

test("a stalled API request fails with a timeout, not a hang", async () => {
  const started = Date.now();
  const result = await client(hangingFetch).safeRequestJson("courses");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /timed out after \d+s on courses/);
  assert.equal(result.status, 504);
  assert.ok(Date.now() - started < 2000);
});

test("a caller's own abort is not reported as a timeout", async () => {
  const controller = new AbortController();
  const pending = client(hangingFetch, 5000).safeRequestJson("courses", {}, controller.signal);
  controller.abort();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error ?? "", /timed out/);
});

test("a stalled download times out waiting for headers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-timeout-"));
  try {
    await assert.rejects(
      client(hangingFetch).downloadFile("https://canvas.example.edu/files/1/download", path.join(dir, "a.bin")),
      /timed out after \d+s/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a prompt response is untouched by the timeout", async () => {
  const ok: typeof fetch = async () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  const result = await client(ok, 5000).safeRequestJson("courses");
  assert.equal(result.ok, true);
});

/** A response whose headers arrive but whose body never does. */
function stalledBody(signalOf: () => AbortSignal | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signalOf()?.addEventListener("abort", () => controller.error(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })), { once: true });
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}

test("a Canvas body that stalls after the headers maps to the timeout error, not a raw abort", async () => {
  let signal: AbortSignal | undefined;
  const stalling: typeof fetch = async (_url, init) => {
    signal = init?.signal ?? undefined;
    return stalledBody(() => signal);
  };
  const result = await client(stalling).safeRequestJson("courses");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /timed out after \d+s on courses/);
  assert.doesNotMatch(result.error ?? "", /aborted/i);
  assert.equal(result.status, 504);
});

test("a download that stops sending bytes times out; one that keeps moving does not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-idle-"));
  try {
    const stalls: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); },
    }), { status: 200 });
    await assert.rejects(client(stalls).downloadFile("https://canvas.example.edu/files/2/download", path.join(dir, "stalled.bin")), /timed out after \d+s on file download/);
    const steady: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < 5; i += 1) {
          controller.enqueue(new Uint8Array([i]));
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        controller.close();
      },
    }), { status: 200 });
    const done = await client(steady, 40).downloadFile("https://canvas.example.edu/files/3/download", path.join(dir, "ok.bin"));
    assert.equal(done.status, "downloaded");
    assert.equal(done.size, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

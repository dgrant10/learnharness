import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type {
  PluginAction,
  PluginActionPlacement,
  PluginBackendContext,
  PluginFrontendContext,
  PluginNotification,
  PluginSettingsSchema,
  PluginToolContext,
  PluginToolRenderer,
  PluginView,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";
import { DEFAULT_CANVAS_STUDY_SETTINGS, type SyncExamResult } from "../src/shared/contracts.ts";

// Linkedom's declarations conflict with modern lib.dom when skipLibCheck is false.
const { parseHTML } = createRequire(import.meta.url)("linkedom") as {
  parseHTML(html: string): { document: Document };
};

test("integrated backend and frontend activate, bridge state/settings/tools, and clean up", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-smoke-"));
  const dataDir = path.join(root, "plugin-data");
  const configFile = path.join(root, "config", "config.json");
  fs.mkdirSync(dataDir, { recursive: true });

  const prevConfig = process.env.CSU_CANVAS_CONFIG_FILE;
  process.env.CSU_CANVAS_CONFIG_FILE = configFile;
  t.after(() => {
    if (prevConfig === undefined) delete process.env.CSU_CANVAS_CONFIG_FILE;
    else process.env.CSU_CANVAS_CONFIG_FILE = prevConfig;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const backendController = new AbortController();
  const frontendController = new AbortController();
  const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
  const notificationListeners = new Set<(event: PluginNotification) => void>();
  const instructions: Array<{ agents: string[]; text: string }> = [];
  const toolFactories: Array<{ agents: string[]; create: (ctx: PluginToolContext) => Array<{ name: string }> }> = [];

  const cleanupBackend = activateBackend({
    manifest: {
      apiVersion: 1,
      id: "canvas-study",
      name: "Canvas Study",
      version: "0.1.0",
      minAppVersion: "0.7.0",
    },
    directory: dataDir,
    dataDirectory: dataDir,
    signal: backendController.signal,
    cleanup() {},
    handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    registerInstructions(contribution: { agents: string[]; text: string }) {
      instructions.push(contribution);
      return () => {};
    },
    registerTools(contribution: { agents: string[]; create: (ctx: PluginToolContext) => Array<{ name: string }> }) {
      toolFactories.push(contribution);
      return () => {};
    },
    events: {
      on() {
        return () => {};
      },
      emit(topic: string, data?: unknown) {
        for (const listener of notificationListeners) {
          listener({ pluginId: "canvas-study", topic, data });
        }
      },
    },
  } as unknown as PluginBackendContext);

  assert.deepEqual([...handlers.keys()].sort(), [
    "configure-curl",
    "detect-exams",
    "get-state",
    "list-courses",
    "login-chrome",
    "read-brief",
    "save-settings",
    "sync-exam",
  ]);
  assert.equal(instructions.length, 1);
  assert.deepEqual(instructions[0]!.agents, ["prober", "teacher", "practice"]);
  assert.equal(toolFactories.length, 1);
  assert.deepEqual(
    toolFactories[0]!.create({} as PluginToolContext).map(tool => tool.name),
    ["canvas_status", "canvas_list_courses", "canvas_inspect_course", "canvas_sync_exam"],
  );

  const views: PluginView[] = [];
  const actions: PluginAction[] = [];
  const placements: PluginActionPlacement[] = [];
  const toolRenderers: PluginToolRenderer[] = [];
  let settingsSchema: PluginSettingsSchema | null = null;
  const getSettingsSchema = (): PluginSettingsSchema | null => settingsSchema;
  let settingsDisposed = 0;

  const { document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
  const noopWidget = () => ({ update() {}, dispose() {} });

  const cleanupFrontend = activateFrontend({
    manifest: {
      apiVersion: 1,
      id: "canvas-study",
      name: "Canvas Study",
      version: "0.1.0",
      minAppVersion: "0.7.0",
    },
    signal: frontendController.signal,
    cleanup() {},
    ui: {
      mountButton(container: HTMLElement, props: { label: string }) {
        const btn = document.createElement("button");
        btn.textContent = props.label;
        container.append(btn);
        return {
          update(next: Partial<{ label: string }>) {
            if (next.label !== undefined) btn.textContent = next.label;
          },
          dispose() {
            btn.remove();
          },
        };
      },
      mountBadge(container: HTMLElement, props: { label: string }) {
        const badge = document.createElement("span");
        badge.textContent = props.label;
        container.append(badge);
        return {
          update(next: Partial<{ label: string }>) {
            if (next.label !== undefined) badge.textContent = next.label;
          },
          dispose() {
            badge.remove();
          },
        };
      },
      mountMarkdown: noopWidget,
      mountTree: noopWidget,
      mountKnowledgePicker: noopWidget,
      openDialog: noopWidget,
      openSurface: noopWidget,
      toast() {},
    },
    registerView(view: PluginView) {
      views.push(view);
      return () => {};
    },
    registerAction(action: PluginAction) {
      actions.push(action);
      return () => {};
    },
    placeAction(placement: PluginActionPlacement) {
      placements.push(placement);
      return () => {};
    },
    registerSettings(schema: PluginSettingsSchema) {
      settingsSchema = schema;
      return {
        update(next: Partial<PluginSettingsSchema>) {
          if (settingsSchema) settingsSchema = { ...settingsSchema, ...next };
        },
        dispose() {
          settingsDisposed++;
        },
      };
    },
    registerToolRenderer(renderer: PluginToolRenderer) {
      toolRenderers.push(renderer);
      return () => {};
    },
    async call<T = unknown>(operation: string, input?: unknown): Promise<T> {
      const handler = handlers.get(operation);
      assert.ok(handler, `Missing backend handler: ${operation}`);
      return (await handler(input)) as T;
    },
    onNotification(listener: (event: PluginNotification) => void) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onResync() {
      return () => {};
    },
    app: {
      pathname: () => "/",
      openSession() {},
      openHome() {},
      openView() {},
      openSettings() {},
    },
  } as unknown as PluginFrontendContext);

  // Let initial get-state refresh settle
  for (let i = 0; i < 6; i++) await Promise.resolve();

  assert.equal(views.length, 1);
  assert.equal(views[0]!.id, "canvas-study");
  assert.equal(actions[0]?.id, "open-canvas-study");
  assert.equal(placements[0]?.location, "sidebar");
  assert.equal(toolRenderers[0]?.toolName, "canvas_sync_exam");
  const initialSchema = getSettingsSchema();
  assert.ok(initialSchema);
  assert.equal(
    initialSchema.rows.find(r => r.key === "maxFileSizeMb")?.value,
    DEFAULT_CANVAS_STUDY_SETTINGS.maxFileSizeMb,
  );

  // Persist a setting through the real backend handler and verify state-changed updates frontend schema
  const maxFileRow = initialSchema.rows.find(r => r.key === "maxFileSizeMb")!;
  await maxFileRow.onChange(128 as never);
  assert.equal(getSettingsSchema()?.rows.find(r => r.key === "maxFileSizeMb")?.value, 128);

  const container = document.getElementById("root") as unknown as HTMLElement;
  const unmount = await views[0]!.mount(container, new AbortController().signal);
  assert.ok(container.querySelector(".lh-canvas-study.cs-root"));
  assert.equal(container.querySelector(".cs-title")?.textContent, "Canvas Study");

  // Verify tool renderer mounts a completed SyncExamResult card cleanly
  const toolContainer = document.createElement("div") as unknown as HTMLElement;
  const sampleResult: SyncExamResult = {
    course: { id: 101, code: "CS 320", name: "Algorithms", term: "Fall 2026", dir: "/tmp/cs320" },
    exam: {
      id: "exam-1",
      slug: "midterm-1",
      title: "Midterm 1",
      dueAt: null,
      pointsPossible: 100,
      sourceKind: "assignment",
      syncedAt: "2026-11-20T12:00:00Z",
      briefPath: "/tmp/cs320/exams/midterm-1/EXAM_BRIEF.md",
    },
    briefPath: "/tmp/cs320/exams/midterm-1/EXAM_BRIEF.md",
    manifestPath: "/tmp/cs320/exams/midterm-1/exam-manifest.json",
    matchedModules: [{ id: 1, name: "Module 1", reason: "Title match", confidence: "high" }],
    filesDownloaded: 2,
    filesSkipped: 0,
    filesConverted: 1,
    filePaths: [{ path: "/tmp/cs320/slides.pptx", convertedPath: "/tmp/cs320/slides.pptx.md", tier: "essential", reason: "Module 1" }],
    exclusions: [],
    uncertainties: [],
    offlineUsed: false,
  };
  const toolAbort = new AbortController();
  const unmountTool = toolRenderers[0]!.mount(toolContainer, {
    toolCallId: "t1",
    toolName: "canvas_sync_exam",
    input: {},
    state: "output-available",
    result: { content: [], details: JSON.parse(JSON.stringify(sampleResult)), isError: false },
    signal: toolAbort.signal,
  });
  assert.match(toolContainer.textContent ?? "", /Midterm 1/);
  if (typeof unmountTool === "function") await unmountTool();

  if (typeof unmount === "function") await unmount();
  assert.equal(container.querySelector(".lh-canvas-study"), null);

  frontendController.abort();
  cleanupFrontend();
  assert.equal(settingsDisposed, 1);

  backendController.abort();
  cleanupBackend();
  assert.equal(handlers.size, 0);
});

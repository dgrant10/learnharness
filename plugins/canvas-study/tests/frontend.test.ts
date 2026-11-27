import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type {
  PluginAction,
  PluginActionPlacement,
  PluginFrontendContext,
  PluginNotification,
  PluginSettingsSchema,
  PluginToolRenderer,
  PluginUi,
  PluginView,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import type {
  CanvasPluginState,
  SyncExamResult,
} from "../src/frontend/api-types.ts";
import { mountCanvasToolCard } from "../src/frontend/tool-card.ts";
import { activate } from "../src/main.ts";

// Linkedom's declarations conflict with modern lib.dom when skipLibCheck is false.
const { parseHTML } = createRequire(import.meta.url)("linkedom") as {
  parseHTML(html: string): { document: Document; Event: typeof Event };
};

interface MountedWidget {
  method: string;
  container: HTMLElement;
  props: Record<string, any>;
  signal: AbortSignal;
  disposed: number;
  updates: Array<Record<string, any>>;
  handle: PluginWidgetHandle<Record<string, any>>;
}

function makeSampleState(overrides: Partial<CanvasPluginState> = {}): CanvasPluginState {
  return {
    revision: 1,
    settings: {
      baseUrl: "https://colostate.instructure.com",
      archiveDir: "/tmp/canvas-archive",
      includeCompletedTerms: false,
      maxFileSizeMb: 50,
      autoRefreshHours: 6,
    },
    auth: {
      authenticated: true,
      authMode: "cookie",
      baseUrl: "https://colostate.instructure.com",
      userName: "Cam Ram",
      loginId: "camram",
      configFile: "/Users/cam/.config/csu-canvas/config.json",
    },
    courses: [
      {
        id: 101,
        courseCode: "CS 320",
        name: "Algorithms",
        term: "Fall 2026",
        currentScore: 93.4,
        currentGrade: "A",
        archivedDir: "/tmp/canvas-archive/cs320",
        lastSyncedAt: "2026-11-20T12:00:00Z",
      },
      {
        id: 202,
        courseCode: "MATH 369",
        name: "Linear Algebra",
        term: "Fall 2026",
        currentScore: 88,
        currentGrade: "B+",
        archivedDir: null,
        lastSyncedAt: null,
      },
    ],
    selectedCourseId: 101,
    examsByCourse: {
      "101": [
        {
          id: "exam-1",
          slug: "midterm-1",
          title: "Midterm 1",
          dueAt: "2026-10-15T18:00:00Z",
          pointsPossible: 100,
          sourceKind: "assignment",
          syncedAt: "2026-11-20T12:00:00Z",
          briefPath: "/tmp/canvas-archive/cs320/exams/midterm-1/EXAM_BRIEF.md",
        },
        {
          id: "exam-2",
          slug: "final-exam",
          title: "Final Exam",
          dueAt: "2026-12-15T18:00:00Z",
          pointsPossible: 150,
          sourceKind: "quiz",
          syncedAt: null,
          briefPath: null,
        },
      ],
      "202": [
        {
          id: "exam-3",
          slug: "midterm-2",
          title: "Midterm 2",
          dueAt: "2026-11-28T18:00:00Z",
          pointsPossible: 100,
          sourceKind: "calendar",
          syncedAt: null,
          briefPath: null,
        },
      ],
    },
    syncing: null,
    lastError: null,
    ...overrides,
  };
}

function makeSyncResult(overrides: Partial<SyncExamResult> = {}): SyncExamResult {
  return {
    course: {
      id: 101,
      code: "CS 320",
      name: "Algorithms",
      term: "Fall 2026",
      dir: "/tmp/canvas-archive/cs320",
    },
    exam: {
      id: "exam-2",
      slug: "final-exam",
      title: "Final Exam",
      dueAt: "2026-12-15T18:00:00Z",
      pointsPossible: 150,
      sourceKind: "quiz",
      syncedAt: "2026-11-27T16:00:00Z",
      briefPath: "/tmp/canvas-archive/cs320/exams/final-exam/EXAM_BRIEF.md",
    },
    briefPath: "/tmp/canvas-archive/cs320/exams/final-exam/EXAM_BRIEF.md",
    manifestPath: "/tmp/canvas-archive/cs320/exams/final-exam/manifest.json",
    matchedModules: [
      {
        id: 11,
        name: "Week 10: Dynamic Programming",
        reason: "Explicitly referenced in Final Exam study guide",
        confidence: "high",
      },
      {
        id: 12,
        name: "Week 11: NP-Completeness",
        reason: "Covered in final week lectures",
        confidence: "medium",
      },
    ],
    filesDownloaded: 4,
    filesSkipped: 1,
    filesConverted: 3,
    filePaths: [
      {
        path: "/tmp/canvas-archive/cs320/dp-slides.pdf",
        convertedPath: "/tmp/canvas-archive/cs320/dp-slides.md",
        tier: "essential",
        reason: "Lecture slides",
      },
    ],
    exclusions: ["Large video recording (>50MB)"],
    uncertainties: ["Practice exam answer key was not posted yet."],
    offlineUsed: false,
    ...overrides,
  };
}

function createHarness(
  initialState: CanvasPluginState = makeSampleState(),
  callOverrides: Record<string, (input: unknown) => unknown | Promise<unknown>> = {},
) {
  const { document, Event: LinkedomEvent } = parseHTML(
    "<!doctype html><html><body><div id='root'></div><div id='dialogs'></div></body></html>",
  );
  const root = document.getElementById("root") as unknown as HTMLElement;
  const dialogHost = document.getElementById("dialogs") as unknown as HTMLElement;
  const controller = new AbortController();

  let currentState = initialState;
  const widgets: MountedWidget[] = [];
  const views: PluginView[] = [];
  const actions: PluginAction[] = [];
  const placements: PluginActionPlacement[] = [];
  const toolRenderers: PluginToolRenderer[] = [];
  const openedViews: string[] = [];
  const openedSessions: string[] = [];
  const rpcCalls: Array<{ operation: string; input: unknown }> = [];
  const notificationListeners = new Set<(event: PluginNotification) => void>();
  const resyncListeners = new Set<() => void>();
  let settingsSchema: PluginSettingsSchema | null = null;
  let settingsDisposed = 0;
  let unregisteredCount = 0;

  const ui = {
    mountButton(container: HTMLElement, props: Record<string, any>, options: { signal: AbortSignal }) {
      const btn = document.createElement("button");
      btn.type = "button";
      const syncDom = (p: Record<string, any>) => {
        btn.textContent = p.label ?? "";
        btn.disabled = Boolean(p.disabled);
        btn.dataset.variant = p.variant ?? "";
      };
      syncDom(props);
      container.replaceChildren(btn);
      const record: MountedWidget = {
        method: "mountButton",
        container,
        props,
        signal: options.signal,
        disposed: 0,
        updates: [],
        handle: {
          update(next) {
            record.updates.push(next);
            record.props = { ...record.props, ...next };
            syncDom(record.props);
          },
          dispose() {
            if (record.disposed) return;
            record.disposed++;
            btn.remove();
          },
        },
      };
      btn.addEventListener("click", () => {
        if (!record.props.disabled) void record.props.onClick?.();
      });
      options.signal.addEventListener("abort", () => record.handle.dispose(), { once: true });
      widgets.push(record);
      return record.handle;
    },
    mountBadge(container: HTMLElement, props: Record<string, any>, options: { signal: AbortSignal }) {
      const span = document.createElement("span");
      span.dataset.slot = "status-badge";
      span.textContent = props.text ?? "";
      if (props.color) span.dataset.color = props.color;
      container.replaceChildren(span);
      const record: MountedWidget = {
        method: "mountBadge",
        container,
        props,
        signal: options.signal,
        disposed: 0,
        updates: [],
        handle: {
          update(next) {
            record.updates.push(next);
            record.props = { ...record.props, ...next };
            span.textContent = record.props.text ?? "";
            if (record.props.color) span.dataset.color = record.props.color;
            else delete span.dataset.color;
          },
          dispose() {
            if (record.disposed) return;
            record.disposed++;
            span.remove();
          },
        },
      };
      options.signal.addEventListener("abort", () => record.handle.dispose(), { once: true });
      widgets.push(record);
      return record.handle;
    },
    mountMarkdown(container: HTMLElement, props: Record<string, any>, options: { signal: AbortSignal }) {
      const div = document.createElement("div");
      div.dataset.markdown = "true";
      div.textContent = props.text ?? "";
      container.replaceChildren(div);
      const record: MountedWidget = {
        method: "mountMarkdown",
        container,
        props,
        signal: options.signal,
        disposed: 0,
        updates: [],
        handle: {
          update(next) {
            record.updates.push(next);
            record.props = { ...record.props, ...next };
            div.textContent = record.props.text ?? "";
          },
          dispose() {
            if (record.disposed) return;
            record.disposed++;
            div.remove();
          },
        },
      };
      options.signal.addEventListener("abort", () => record.handle.dispose(), { once: true });
      widgets.push(record);
      return record.handle;
    },
    openDialog(props: Record<string, any>, options: { signal: AbortSignal }) {
      const container = document.createElement("div") as unknown as HTMLElement;
      container.dataset.dialogTitle = props.title ?? "";
      dialogHost.append(container);
      const contentController = new AbortController();
      let cleanup: void | (() => void);
      const record: MountedWidget = {
        method: "openDialog",
        container,
        props,
        signal: options.signal,
        disposed: 0,
        updates: [],
        handle: {
          update(next) {
            record.updates.push(next);
            record.props = { ...record.props, ...next };
          },
          dispose() {
            if (record.disposed) return;
            record.disposed++;
            contentController.abort();
            cleanup?.();
            container.remove();
          },
        },
      };
      if (typeof props.content === "function") {
        cleanup = props.content(container, contentController.signal) as void | (() => void);
      }
      options.signal.addEventListener("abort", () => record.handle.dispose(), { once: true });
      widgets.push(record);
      return record.handle;
    },
  } as unknown as PluginUi;

  const ctx = {
    manifest: {
      apiVersion: 1,
      id: "canvas-study",
      name: "Canvas Study",
      version: "0.1.0",
      minAppVersion: "0.7.0",
    },
    signal: controller.signal,
    ui,
    registerView(view: PluginView) {
      views.push(view);
      return () => {
        unregisteredCount++;
      };
    },
    registerAction(action: PluginAction) {
      actions.push(action);
      return () => {
        unregisteredCount++;
      };
    },
    placeAction(placement: PluginActionPlacement) {
      placements.push(placement);
      return () => {
        unregisteredCount++;
      };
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
      return () => {
        unregisteredCount++;
      };
    },
    async call<T = unknown>(operation: string, input?: unknown): Promise<T> {
      rpcCalls.push({ operation, input });
      if (operation in callOverrides) {
        return (await callOverrides[operation]!(input)) as T;
      }
      switch (operation) {
        case "get-state":
          return currentState as T;
        case "save-settings": {
          const patch = (input ?? {}) as Partial<CanvasPluginState["settings"]>;
          currentState = {
            ...currentState,
            revision: currentState.revision + 1,
            settings: { ...currentState.settings, ...patch },
          };
          return currentState as T;
        }
        case "read-brief": {
          const { briefPath } = input as { briefPath: string };
          return { content: `# Exam Brief\n\nLoaded from \`${briefPath}\`` } as T;
        }
        default:
          return currentState as T;
      }
    },
    onNotification(listener: (event: PluginNotification) => void) {
      notificationListeners.add(listener);
      return () => {
        notificationListeners.delete(listener);
      };
    },
    onResync(listener: () => void) {
      resyncListeners.add(listener);
      return () => {
        resyncListeners.delete(listener);
      };
    },
    app: {
      pathname: () => "/",
      openSession(id: string) {
        openedSessions.push(id);
      },
      openHome() {},
      openView(id: string) {
        openedViews.push(id);
      },
      openSettings() {},
    },
  } as unknown as PluginFrontendContext;

  return {
    document,
    Event: LinkedomEvent,
    root,
    dialogHost,
    controller,
    widgets,
    views,
    actions,
    placements,
    toolRenderers,
    openedViews,
    openedSessions,
    rpcCalls,
    getSettingsSchema: () => settingsSchema,
    getSettingsDisposed: () => settingsDisposed,
    getUnregisteredCount: () => unregisteredCount,
    setState(next: CanvasPluginState) {
      currentState = next;
    },
    emitNotification(topic: string, data?: unknown) {
      for (const listener of notificationListeners) {
        listener({ pluginId: "canvas-study", topic, data });
      }
    },
    ctx,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

test("activate registers view, sidebar action, settings, and tool renderer, and disposes cleanly", async () => {
  const h = createHarness();
  const dispose = activate(h.ctx);
  await flushMicrotasks();

  assert.deepEqual(
    h.views.map(v => ({ id: v.id, name: v.name })),
    [{ id: "canvas-study", name: "Canvas Study" }],
  );
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0]!.id, "open-canvas-study");
  assert.ok(h.actions[0]!.icon?.includes("<svg"));
  assert.deepEqual(h.placements, [
    { id: "canvas-study-sidebar", actionId: "open-canvas-study", location: "sidebar" },
  ]);

  await h.actions[0]!.run({ placement: "sidebar", surface: "sidebar" });
  assert.deepEqual(h.openedViews, ["canvas-study"]);

  assert.deepEqual(
    h.toolRenderers.map(t => t.toolName),
    ["canvas_sync_exam"],
  );

  const schema = h.getSettingsSchema();
  assert.ok(schema);
  assert.deepEqual(
    schema.rows.map(r => r.key),
    ["baseUrl", "archiveDir", "includeCompletedTerms", "maxFileSizeMb", "autoRefreshHours"],
  );
  assert.equal(schema.rows[0]!.value, "https://colostate.instructure.com");
  assert.equal(schema.rows[3]!.value, 50);

  // Changing a setting persists via save-settings and updates schema
  const toggleRow = schema.rows.find(r => r.key === "includeCompletedTerms")!;
  await toggleRow.onChange(true as never);
  assert.ok(
    h.rpcCalls.some(
      c =>
        c.operation === "save-settings" &&
        (c.input as { includeCompletedTerms?: boolean }).includeCompletedTerms === true,
    ),
  );
  assert.equal(
    h.getSettingsSchema()!.rows.find(r => r.key === "includeCompletedTerms")!.value,
    true,
  );

  // Abort disposes registrations and settings handle once
  h.controller.abort();
  dispose();
  assert.equal(h.getSettingsDisposed(), 1);
  assert.equal(h.getUnregisteredCount(), 4);

  // Already-aborted activation is inert
  const aborted = createHarness();
  aborted.controller.abort();
  activate(aborted.ctx)();
  assert.equal(aborted.views.length, 0);
  assert.equal(aborted.actions.length, 0);
  assert.equal(aborted.toolRenderers.length, 0);
});

test("canvas view renders courses/exams, auth dialog, sync-exam, brief preview, and launches study session", async () => {
  const syncedState = makeSampleState({
    revision: 2,
    examsByCourse: {
      ...makeSampleState().examsByCourse,
      "101": [
        ...makeSampleState().examsByCourse["101"]!.slice(0, 1),
        makeSyncResult().exam,
      ],
    },
  });

  const h = createHarness(makeSampleState(), {
    "detect-exams": async input => {
      const { courseId } = input as { courseId: number };
      return makeSampleState({ revision: 2, selectedCourseId: courseId });
    },
    "configure-curl": async () => makeSampleState({ revision: 3 }),
    "sync-exam": async () => ({
      state: syncedState,
      result: makeSyncResult(),
    }),
  });

  const dispose = activate(h.ctx);
  await flushMicrotasks();

  const viewSignal = new AbortController();
  const unmount = await h.views[0]!.mount(h.root, viewSignal.signal);
  await flushMicrotasks();

  // Auth status + user rendered
  assert.match(h.root.textContent ?? "", /Connected/);
  assert.match(h.root.textContent ?? "", /Cam Ram \(camram\)/);

  // Courses rendered with codes and grades
  const select = h.root.querySelector("select") as HTMLSelectElement;
  assert.ok(select);
  assert.equal(select.options.length, 2);
  assert.match(select.options[0]!.textContent ?? "", /CS 320 — Algorithms \(A · 93\.4%\)/);

  // Initial synced exam brief auto-loads
  assert.match(
    h.root.querySelector("[data-markdown]")?.textContent ?? "",
    /midterm-1\/EXAM_BRIEF\.md/,
  );

  // Open Paste cURL / Cookie dialog and submit
  const curlBtn = Array.from(h.root.querySelectorAll("button")).find(b =>
    b.textContent?.includes("Paste cURL / Cookie"),
  )!;
  curlBtn.click();
  await flushMicrotasks();

  const dialog = h.dialogHost.querySelector("[data-dialog-title='Configure Canvas Session']");
  assert.ok(dialog);
  const textarea = dialog.querySelector("textarea")!;
  textarea.value = "curl https://colostate.instructure.com -H 'Cookie: canvas_session=abc'";
  const saveBtn = Array.from(dialog.querySelectorAll("button")).find(b =>
    b.textContent?.includes("Save session"),
  )!;
  saveBtn.click();
  await flushMicrotasks();

  assert.ok(
    h.rpcCalls.some(
      c =>
        c.operation === "configure-curl" &&
        String((c.input as { input: string }).input).includes("canvas_session=abc"),
    ),
  );
  assert.equal(h.dialogHost.children.length, 0);

  // Switching course triggers detect-exams
  select.options[1]!.selected = true;
  select.dispatchEvent(new h.Event("change"));
  await flushMicrotasks();
  assert.ok(
    h.rpcCalls.some(
      c => c.operation === "detect-exams" && (c.input as { courseId: number }).courseId === 202,
    ),
  );
  assert.match(h.root.textContent ?? "", /Midterm 2/);

  // Live sync-progress notification displays banner
  h.emitNotification("sync-progress", {
    courseId: 101,
    examQuery: "Final Exam",
    message: "Downloading 4 essential files...",
  });
  await flushMicrotasks();
  assert.match(
    h.root.querySelector("[role='status']")?.textContent ?? "",
    /Final Exam: Downloading 4 essential files\.\.\./,
  );

  // Custom exam query sync triggers sync-exam and renders new brief
  const queryInput = h.root.querySelector("input[type='text']") as HTMLInputElement;
  queryInput.value = "Final Exam";
  const customSyncBtn = Array.from(
    h.root.querySelectorAll<HTMLButtonElement>(".cs-custom-query button"),
  ).find(b => b.textContent?.includes("Sync Exam Pack"))!;
  customSyncBtn.click();
  await flushMicrotasks();

  assert.ok(
    h.rpcCalls.some(
      c =>
        c.operation === "sync-exam" &&
        (c.input as { examQuery: string }).examQuery === "Final Exam",
    ),
  );
  assert.match(
    h.root.querySelector("[data-markdown]")?.textContent ?? "",
    /final-exam\/EXAM_BRIEF\.md/,
  );

  // Start Study Session posts /api/chats, copies prompt, and opens session
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const copied: string[] = [];

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: "chat_study_99", title: "CS 320 — Final Exam" };
      },
    } as Response;
  }) as typeof fetch;

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        async writeText(text: string) {
          copied.push(text);
        },
      },
    },
  });

  try {
    const startBtn = Array.from(h.root.querySelectorAll("button")).find(b =>
      b.textContent?.includes("Start Study Session"),
    )!;
    startBtn.click();
    await flushMicrotasks();

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0]!.url, "/api/chats");
    assert.equal(
      JSON.parse(String(fetchCalls[0]!.init?.body)).title,
      "CS 320 — Final Exam",
    );
    assert.equal(copied.length, 1);
    assert.match(copied[0]!, /final-exam\/EXAM_BRIEF\.md/);
    assert.deepEqual(h.openedSessions, ["chat_study_99"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  }

  // Also verify login-chrome & unauthenticated badge rendering
  const unauthState = makeSampleState({
    revision: 4,
    auth: {
      authenticated: false,
      authMode: "none",
      baseUrl: "https://colostate.instructure.com",
      configFile: "/Users/cam/.config/csu-canvas/config.json",
      error: "Session cookie expired",
    },
  });
  h.setState(unauthState);
  h.emitNotification("state-changed");
  await flushMicrotasks();
  assert.match(h.root.textContent ?? "", /Expired or Signed Out/);
  assert.match(h.root.textContent ?? "", /Session cookie expired/);

  const ssoBtn = Array.from(h.root.querySelectorAll("button")).find(b =>
    b.textContent?.includes("Sign in with CSU Chrome SSO"),
  )!;
  ssoBtn.click();
  await flushMicrotasks();
  assert.ok(h.rpcCalls.some(c => c.operation === "login-chrome"));

  // Cleanup unmounts view DOM and disposes widgets
  viewSignal.abort();
  if (typeof unmount === "function") await unmount();
  assert.equal(h.root.querySelector(".lh-canvas-study"), null);
  assert.ok(h.widgets.every(w => w.disposed >= 1));
  dispose();
});

test("tool card renders input-available, output-available with SyncExamResult, and output-error", () => {
  const { document } = parseHTML("<!doctype html><html><body><div id='slot'></div></body></html>");
  const slot = document.getElementById("slot") as unknown as HTMLElement;

  // input-available
  const c1 = new AbortController();
  const cleanup1 = mountCanvasToolCard(slot, {
    toolName: "canvas_sync_exam",
    toolCallId: "tc-1",
    input: { course: "CS 320", examQuery: "Midterm 2", offline: true },
    state: "input-available",
    signal: c1.signal,
  });
  assert.match(slot.textContent ?? "", /Syncing\.\.\./);
  assert.match(slot.textContent ?? "", /Course: CS 320/);
  assert.match(slot.textContent ?? "", /Exam: Midterm 2/);
  assert.match(slot.textContent ?? "", /Offline/);
  cleanup1();
  assert.equal(slot.children.length, 0);

  // output-available with SyncExamResult
  const c2 = new AbortController();
  const result = makeSyncResult();
  mountCanvasToolCard(slot, {
    toolName: "canvas_sync_exam",
    toolCallId: "tc-2",
    input: { course: 101, examQuery: "Final Exam" },
    state: "output-available",
    output: result,
    signal: c2.signal,
  });
  const text = slot.textContent ?? "";
  assert.match(text, /CS 320 — Algorithms/);
  assert.match(text, /Final Exam/);
  assert.match(text, /Downloaded: 4/);
  assert.match(text, /Converted: 3/);
  assert.match(text, /Skipped: 1/);
  assert.match(text, /Week 10: Dynamic Programming/);
  assert.match(text, /Week 11: NP-Completeness/);
  assert.match(text, /final-exam\/EXAM_BRIEF\.md/);
  assert.match(text, /Practice exam answer key was not posted yet\./);
  c2.abort();
  assert.equal(slot.children.length, 0);

  // output-error
  const c3 = new AbortController();
  const cleanup3 = mountCanvasToolCard(slot, {
    toolName: "canvas_sync_exam",
    toolCallId: "tc-3",
    input: { course: "CS 320", examQuery: "Final Exam" },
    state: "output-error",
    errorText: "Canvas session expired (401)",
    signal: c3.signal,
  });
  assert.match(slot.textContent ?? "", /Failed/);
  assert.match(slot.textContent ?? "", /Canvas session expired \(401\)/);
  cleanup3();
  assert.equal(slot.children.length, 0);
});

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { Type } from "typebox";
import {
  CanvasAuthExpiredError,
  CanvasClient,
  expandHome,
  interactiveBrowserLogin,
  loadConfig,
  resolveCanvasBaseUrl,
  saveConfig,
  toPublicAuthStatus,
} from "./canvas/client.ts";
import {
  inspectCourse,
  listCoursesWithLocalMeta,
  syncExamBundle,
} from "./canvas/exam-bundle.ts";
import {
  DEFAULT_CANVAS_STUDY_SETTINGS,
  type CanvasAuthStatus,
  type CourseSummary,
  type CanvasPluginState,
  type CanvasStudySettings,
  type SyncExamResult,
} from "./shared/contracts.ts";

const AGENT_INSTRUCTIONS = [
  "Canvas Study gives you access to the learner's CSU Canvas LMS courses, exam scopes, and synced study materials.",
  "When the learner asks about a class, exam, midterm, quiz, syllabus, or Canvas course material:",
  "1. Check available courses with `canvas_list_courses` and inspect the relevant course with `canvas_inspect_course`.",
  "2. Call `canvas_sync_exam` to resolve the exam's scope, download/convert scoped study materials, and generate `EXAM_BRIEF.md`.",
  "3. Read the generated `EXAM_BRIEF.md` and the synced `.md` (including `.pptx.md`, `.docx.md`, `.csv.md`) or `.pdf` files directly before teaching, probing, or generating practice questions.",
  "4. If Canvas authentication is missing or expired, tell the learner to sign in via the Canvas Study panel (Chrome Login or Paste Cookie / cURL).",
  "Solutions and answer keys are quarantined under `_answer-keys/` for a later timed mock exam and are deliberately unreadable to you. Do not try to open them, look for copies, or ask the learner to paste them; teach and quiz from the study materials instead.",
].join("\n");

function parseStoredSettings(raw: unknown): CanvasStudySettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_CANVAS_STUDY_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    baseUrl:
      typeof obj.baseUrl === "string" && obj.baseUrl.trim()
        ? resolveCanvasBaseUrl(obj.baseUrl)
        : DEFAULT_CANVAS_STUDY_SETTINGS.baseUrl,
    archiveDir:
      typeof obj.archiveDir === "string" && obj.archiveDir.trim()
        ? obj.archiveDir.trim()
        : DEFAULT_CANVAS_STUDY_SETTINGS.archiveDir,
    includeCompletedTerms:
      typeof obj.includeCompletedTerms === "boolean"
        ? obj.includeCompletedTerms
        : DEFAULT_CANVAS_STUDY_SETTINGS.includeCompletedTerms,
    maxFileSizeMb:
      typeof obj.maxFileSizeMb === "number" && Number.isFinite(obj.maxFileSizeMb) && obj.maxFileSizeMb > 0
        ? obj.maxFileSizeMb
        : DEFAULT_CANVAS_STUDY_SETTINGS.maxFileSizeMb,
    autoRefreshHours:
      typeof obj.autoRefreshHours === "number" &&
      Number.isFinite(obj.autoRefreshHours) &&
      obj.autoRefreshHours >= 0
        ? obj.autoRefreshHours
        : DEFAULT_CANVAS_STUDY_SETTINGS.autoRefreshHours,
  };
}

function validateSettingsPatch(
  patch: unknown,
  current: CanvasStudySettings,
): CanvasStudySettings {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Settings update must be a JSON object.");
  }
  const obj = patch as Record<string, unknown>;
  const allowed = new Set([
    "baseUrl",
    "archiveDir",
    "includeCompletedTerms",
    "maxFileSizeMb",
    "autoRefreshHours",
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`Unsupported setting key: ${key}`);
  }

  const next: CanvasStudySettings = { ...current };
  if (obj.baseUrl !== undefined) {
    if (typeof obj.baseUrl !== "string" || !obj.baseUrl.trim()) {
      throw new Error("baseUrl must be a non-empty URL or campus preset.");
    }
    next.baseUrl = resolveCanvasBaseUrl(obj.baseUrl);
  }
  if (obj.archiveDir !== undefined) {
    if (typeof obj.archiveDir !== "string" || !obj.archiveDir.trim()) {
      throw new Error("archiveDir must be a non-empty directory path.");
    }
    next.archiveDir = obj.archiveDir.trim();
  }
  if (obj.includeCompletedTerms !== undefined) {
    if (typeof obj.includeCompletedTerms !== "boolean") {
      throw new Error("includeCompletedTerms must be a boolean.");
    }
    next.includeCompletedTerms = obj.includeCompletedTerms;
  }
  if (obj.maxFileSizeMb !== undefined) {
    if (typeof obj.maxFileSizeMb !== "number" || !Number.isFinite(obj.maxFileSizeMb) || obj.maxFileSizeMb <= 0) {
      throw new Error("maxFileSizeMb must be a positive number.");
    }
    next.maxFileSizeMb = obj.maxFileSizeMb;
  }
  if (obj.autoRefreshHours !== undefined) {
    if (typeof obj.autoRefreshHours !== "number" || !Number.isFinite(obj.autoRefreshHours) || obj.autoRefreshHours < 0) {
      throw new Error("autoRefreshHours must be a non-negative number.");
    }
    next.autoRefreshHours = obj.autoRefreshHours;
  }
  return next;
}

function writeSettingsAtomic(filePath: string, settings: CanvasStudySettings): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.settings-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function assertObjectInput(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${label} input must be an object.`);
  }
  return input as Record<string, unknown>;
}

function isPathInsideRoot(targetPath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const AUTH_HELP = "Ask the learner to sign in via the Canvas Study panel (Chrome Login or Paste Cookie / cURL).";

/**
 * Auth status as the model may see it: no raw error text (it can echo
 * Canvas responses or pasted input), only a short state.
 */
export function modelSafeAuth(auth: CanvasAuthStatus): {
  authenticated: boolean;
  authMode: CanvasAuthStatus["authMode"];
  baseUrl: string;
  status: "ok" | "not-configured" | "needs-sign-in";
  userName?: string;
} {
  const status = auth.authenticated && !auth.error ? "ok" : auth.authMode === "none" ? "not-configured" : "needs-sign-in";
  return {
    authenticated: auth.authenticated,
    authMode: auth.authMode,
    baseUrl: auth.baseUrl,
    status,
    ...(auth.userName ? { userName: auth.userName } : {}),
  };
}

/** Course fields the model may see: no scores or grades. */
export function modelSafeCourse(course: CourseSummary): Omit<CourseSummary, "currentScore" | "currentGrade"> {
  const { currentScore: _score, currentGrade: _grade, ...rest } = course;
  return rest;
}

/** Replace auth failures (whose messages may carry Canvas response text) with a short status. */
function modelSafeError(err: unknown): Error {
  if (err instanceof CanvasAuthExpiredError) {
    return new Error(`Canvas sign-in is missing or expired. ${AUTH_HELP}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

function formatSyncSummaryText(result: SyncExamResult): string {
  const essential = result.filePaths.filter((f) => f.tier === "essential");
  const helpful = result.filePaths.filter((f) => f.tier === "helpful");
  const lines = [
    `Synced "${result.exam.title}" for ${result.course.code || result.course.name} (${result.offlineUsed ? "offline snapshot" : "live Canvas"}).`,
    `- Brief: ${result.briefPath}`,
    `- Manifest: ${result.manifestPath}`,
    `- Matched Modules: ${result.matchedModules.length}`,
    `- Files: ${essential.length} essential, ${helpful.length} helpful (${result.filesDownloaded} downloaded, ${result.filesSkipped} skipped, ${result.filesConverted} converted to .md)`,
  ];
  if (result.answerKeysQuarantined) {
    lines.push(`- Answer keys withheld: ${result.answerKeysQuarantined} (quarantined for mock-exam grading; not readable)`);
  }
  if (result.uncertainties.length > 0) {
    lines.push(`- Uncertainties (${result.uncertainties.length}): ${result.uncertainties.join(" | ")}`);
  }
  return lines.join("\n");
}

export function activate(ctx: PluginBackendContext): () => void {
  const settingsFile = path.join(ctx.dataDirectory, "settings.json");
  let settings: CanvasStudySettings;
  try {
    settings = parseStoredSettings(JSON.parse(fs.readFileSync(settingsFile, "utf8")));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      settings = { ...DEFAULT_CANVAS_STUDY_SETTINGS };
    } else {
      settings = { ...DEFAULT_CANVAS_STUDY_SETTINGS };
    }
  }

  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) {
      throw new Error("Canvas Study plugin is disabled.");
    }
  };

  const emitSafe = (topic: string, data?: unknown) => {
    if (!disposed && !ctx.signal.aborted) {
      ctx.events.emit(topic, data);
    }
  };

  const initialCfg = loadConfig();
  const state: CanvasPluginState = {
    revision: 1,
    settings: { ...settings },
    auth: toPublicAuthStatus({
      ...initialCfg,
      baseUrl: settings.baseUrl || initialCfg.baseUrl,
    }),
    courses: [],
    examsByCourse: {},
    syncing: null,
    lastError: null,
  };

  const snapshotState = (): CanvasPluginState => structuredClone(state);
  const bumpState = (emitEvent = true): CanvasPluginState => {
    state.revision += 1;
    const snap = snapshotState();
    if (emitEvent) emitSafe("state-changed", snap);
    return snap;
  };

  const buildClientOrNull = (): CanvasClient | null => {
    const cfg = loadConfig();
    if (!cfg.authenticated) return null;
    return new CanvasClient({ baseUrl: settings.baseUrl || cfg.baseUrl });
  };

  const refreshAuthStatus = async (verifyProfile: boolean): Promise<CanvasAuthStatus> => {
    const cfg = loadConfig();
    const baseUrl = settings.baseUrl || cfg.baseUrl;
    if (!cfg.authenticated) {
      state.auth = toPublicAuthStatus({ ...cfg, baseUrl });
      return state.auth;
    }

    if (!verifyProfile) {
      state.auth = toPublicAuthStatus(
        { ...cfg, baseUrl },
        {
          ...(state.auth.userName ? { userName: state.auth.userName } : {}),
          ...(state.auth.loginId ? { loginId: state.auth.loginId } : {}),
        },
      );
      return state.auth;
    }

    try {
      const client = new CanvasClient({ baseUrl });
      const profile = await client.getProfile(ctx.signal);
      state.auth = toPublicAuthStatus(
        { ...cfg, baseUrl, authenticated: true },
        {
          userName: profile.name,
          loginId: profile.login_id ?? profile.primary_email,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const expired = err instanceof CanvasAuthExpiredError;
      state.auth = toPublicAuthStatus(
        { ...cfg, baseUrl, authenticated: !expired },
        { error: msg },
      );
    }
    return state.auth;
  };

  const handleAuthError = (err: unknown) => {
    if (err instanceof CanvasAuthExpiredError) {
      const cfg = loadConfig();
      state.auth = toPublicAuthStatus(
        { ...cfg, baseUrl: settings.baseUrl || cfg.baseUrl, authenticated: false },
        { error: err.message },
      );
    }
  };

  const refreshCourses = async (): Promise<CanvasPluginState> => {
    const client = buildClientOrNull();
    try {
      const { courses } = await listCoursesWithLocalMeta(client, {
        archiveDir: settings.archiveDir,
        includeCompleted: settings.includeCompletedTerms,
        signal: ctx.signal,
      });
      state.courses = courses;
      state.lastError = null;
      await refreshAuthStatus(false);
    } catch (err) {
      handleAuthError(err);
      state.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
    return bumpState();
  };

  const refreshExamsForCourse = async (courseQuery: string | number): Promise<{
    state: CanvasPluginState;
    inspected: Awaited<ReturnType<typeof inspectCourse>>;
  }> => {
    const client = buildClientOrNull();
    try {
      const inspected = await inspectCourse(client, {
        course: courseQuery,
        archiveDir: settings.archiveDir,
        includeCompleted: settings.includeCompletedTerms,
        signal: ctx.signal,
      });
      state.selectedCourseId = inspected.course.id;
      state.examsByCourse[String(inspected.course.id)] = inspected.exams;
      if (!state.courses.some((c) => c.id === inspected.course.id)) {
        state.courses = [...state.courses, inspected.course];
      }
      state.lastError = null;
      await refreshAuthStatus(false);
      return { state: bumpState(), inspected };
    } catch (err) {
      handleAuthError(err);
      state.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  };

  const executeExamSync = async (params: {
    course: string | number;
    examQuery: string;
    offline?: boolean;
  }): Promise<{ state: CanvasPluginState; result: SyncExamResult }> => {
    const numericId = Number(params.course);
    const matchingCourse = state.courses.find(
      (c) =>
        String(c.id) === String(params.course) ||
        c.courseCode.toLowerCase() === String(params.course).toLowerCase(),
    );
    const courseIdForEvents = matchingCourse?.id ?? (Number.isInteger(numericId) ? numericId : 0);

    const reportProgress = (message: string) => {
      state.syncing = { courseId: courseIdForEvents, examQuery: params.examQuery, message };
      emitSafe("sync-progress", { courseId: courseIdForEvents, examQuery: params.examQuery, message });
    };

    reportProgress(`Starting sync for "${params.examQuery}"...`);
    emitSafe("state-changed", snapshotState());

    try {
      const client = params.offline ? null : buildClientOrNull();
      const result = await syncExamBundle(client, {
        course: params.course,
        examQuery: params.examQuery,
        archiveDir: settings.archiveDir,
        maxFileSizeMb: settings.maxFileSizeMb,
        offline: params.offline,
        onProgress: reportProgress,
        signal: ctx.signal,
      });

      state.selectedCourseId = result.course.id;
      const existingExams = state.examsByCourse[String(result.course.id)] ?? [];
      const updatedExams = existingExams.some((e) => e.slug === result.exam.slug)
        ? existingExams.map((e) => (e.slug === result.exam.slug ? result.exam : e))
        : [...existingExams, result.exam];
      state.examsByCourse[String(result.course.id)] = updatedExams;
      state.syncing = null;
      state.lastError = null;
      await refreshAuthStatus(false);
      const nextState = bumpState();
      return { state: nextState, result };
    } catch (err) {
      handleAuthError(err);
      state.syncing = null;
      state.lastError = err instanceof Error ? err.message : String(err);
      bumpState();
      throw err;
    }
  };

  // Register instructions for prober, teacher, and practice agents.
  const unregisterInstructions = ctx.registerInstructions({
    agents: ["prober", "teacher", "practice"],
    text: AGENT_INSTRUCTIONS,
  });

  // Register native Pi tools for prober, teacher, and practice agents.
  const unregisterTools = ctx.registerTools({
    agents: ["prober", "teacher", "practice"],
    create(): AgentTool<any>[] {
      const statusParams = Type.Object({});
      const canvasStatusTool: AgentTool<typeof statusParams> = {
        name: "canvas_status",
        label: "Canvas Status",
        description:
          "Check Canvas LMS authentication status, configured base URL, archive directory, and Canvas Study plugin settings (never returns secrets).",
        parameters: statusParams,
        async execute(_toolCallId, _params, signal) {
          assertActive();
          signal?.throwIfAborted();
          const auth = modelSafeAuth(await refreshAuthStatus(true));
          const payload = {
            auth,
            archiveDir: expandHome(settings.archiveDir),
            settings: { ...settings },
          };
          return {
            content: [
              {
                type: "text",
                text: [
                  `Canvas Status (${auth.baseUrl}): ${auth.authenticated ? `authenticated via ${auth.authMode}` : "not authenticated"}`,
                  auth.userName ? `User: ${auth.userName}` : null,
                  `Archive Dir: ${payload.archiveDir}`,
                  auth.status === "ok" ? null : `Sign-in needed. ${AUTH_HELP}`,
                ]
                  .filter(Boolean)
                  .join("\n"),
              },
            ],
            details: payload,
          };
        },
      };

      const listCoursesParams = Type.Object({
        refresh: Type.Optional(
          Type.Boolean({ description: "Force refresh from Canvas API instead of using cached courses." }),
        ),
      });
      const canvasListCoursesTool: AgentTool<typeof listCoursesParams> = {
        name: "canvas_list_courses",
        label: "List Canvas Courses",
        description:
          "List enrolled and locally archived Canvas courses with IDs, course codes, and terms.",
        parameters: listCoursesParams,
        async execute(_toolCallId, params, signal) {
          assertActive();
          signal?.throwIfAborted();
          if (params.refresh || state.courses.length === 0) {
            try {
              await refreshCourses();
            } catch (err) {
              throw modelSafeError(err);
            }
          }
          const courses = state.courses.map(modelSafeCourse);
          const summary =
            courses.length === 0
              ? "No Canvas courses found."
              : courses
                  .map(
                    (c) =>
                      `- [${c.id}] ${c.courseCode ? `${c.courseCode}: ` : ""}${c.name}${c.term ? ` (${c.term})` : ""}`,
                  )
                  .join("\n");
          return {
            content: [{ type: "text", text: summary }],
            details: { courses },
          };
        },
      };

      const inspectCourseParams = Type.Object({
        course: Type.Union([Type.String({ minLength: 1 }), Type.Number()], {
          description: "Course ID, course code (e.g. CS 314), or course name substring.",
        }),
        refresh: Type.Optional(
          Type.Boolean({ description: "Refresh course metadata from Canvas API." }),
        ),
      });
      const canvasInspectCourseTool: AgentTool<typeof inspectCourseParams> = {
        name: "canvas_inspect_course",
        label: "Inspect Canvas Course",
        description:
          "Inspect a Canvas course to see detected exams/midterms/finals, modules, and recent announcements.",
        parameters: inspectCourseParams,
        async execute(_toolCallId, params, signal) {
          assertActive();
          signal?.throwIfAborted();
          let inspected: Awaited<ReturnType<typeof refreshExamsForCourse>>["inspected"];
          try {
            ({ inspected } = await refreshExamsForCourse(params.course));
          } catch (err) {
            throw modelSafeError(err);
          }
          const examLines = inspected.exams.length
            ? inspected.exams.map(
                (e) =>
                  `  - ${e.title} (id: ${e.id}, due: ${e.dueAt ?? "TBD"}, source: ${e.sourceKind}${e.briefPath ? `, brief: ${e.briefPath}` : ""})`,
              )
            : ["  - (No exams detected)"];
          const text = [
            `Course: ${inspected.course.courseCode ? `${inspected.course.courseCode} — ` : ""}${inspected.course.name} (id: ${inspected.course.id})${inspected.offlineUsed ? " [offline]" : ""}`,
            `Detected Exams (${inspected.exams.length}):`,
            ...examLines,
            `Modules: ${inspected.modules.length}`,
            `Announcements: ${inspected.announcements.length}`,
          ].join("\n");
          return {
            content: [{ type: "text", text }],
            details: { ...inspected, course: modelSafeCourse(inspected.course) },
          };
        },
      };

      const syncExamParams = Type.Object({
        course: Type.Union([Type.String({ minLength: 1 }), Type.Number()], {
          description: "Course ID, course code, or course name substring.",
        }),
        examQuery: Type.String({
          minLength: 1,
          description: 'Exam title, slug, ID, or query (e.g. "Exam 2", "Midterm", "Final").',
        }),
        offline: Type.Optional(
          Type.Boolean({ description: "Use local _raw/ snapshot only without making Canvas API requests." }),
        ),
      });
      const canvasSyncExamTool: AgentTool<typeof syncExamParams> = {
        name: "canvas_sync_exam",
        label: "Sync Canvas Exam Scope",
        description:
          "Resolve a Canvas exam's study scope, selectively download scoped files, convert .pptx/.docx/.csv to Markdown, and write EXAM_BRIEF.md and exam-manifest.json.",
        parameters: syncExamParams,
        async execute(_toolCallId, params, signal) {
          assertActive();
          signal?.throwIfAborted();
          let result: SyncExamResult;
          try {
            ({ result } = await executeExamSync(params));
          } catch (err) {
            throw modelSafeError(err);
          }
          return {
            content: [{ type: "text", text: formatSyncSummaryText(result) }],
            details: result,
          };
        },
      };

      return [
        canvasStatusTool,
        canvasListCoursesTool,
        canvasInspectCourseTool,
        canvasSyncExamTool,
      ];
    },
  });

  // Register RPC handlers for the frontend bridge.
  const unregisters = [
    unregisterInstructions,
    unregisterTools,
    ctx.handle("get-state", async () => {
      assertActive();
      await refreshAuthStatus(false);
      return snapshotState();
    }),
    ctx.handle("save-settings", async (input) => {
      assertActive();
      const next = validateSettingsPatch(input, settings);
      writeSettingsAtomic(settingsFile, next);
      settings = next;
      state.settings = { ...next };

      // Keep csu-canvas shared config aligned on baseUrl & archiveDir without touching credentials.
      const cfg = loadConfig();
      if (cfg.baseUrl !== next.baseUrl || cfg.archiveDir !== path.resolve(expandHome(next.archiveDir))) {
        saveConfig({ baseUrl: next.baseUrl, archiveDir: next.archiveDir });
      }

      await refreshAuthStatus(false);
      return bumpState();
    }),
    ctx.handle("login-chrome", async () => {
      assertActive();
      const loginRes = await interactiveBrowserLogin({
        baseUrl: settings.baseUrl,
        signal: ctx.signal,
        onProgress: (msg) => emitSafe("sync-progress", { courseId: 0, examQuery: "auth", message: msg }),
      });
      const cfg = loadConfig();
      state.auth = toPublicAuthStatus(
        { ...cfg, baseUrl: loginRes.baseUrl, authenticated: true },
        {
          userName: loginRes.user.name,
          loginId: loginRes.user.loginId ?? loginRes.user.email,
        },
      );
      state.lastError = null;
      return bumpState();
    }),
    ctx.handle("configure-curl", async (input) => {
      assertActive();
      const obj = assertObjectInput(input, "configure-curl");
      if (typeof obj.input !== "string" || !obj.input.trim()) {
        throw new Error("Please paste a Canvas cookie header or Copy as cURL command.");
      }
      const saved = saveConfig({ curlCommand: obj.input, baseUrl: settings.baseUrl });
      if (!saved.authenticated) {
        throw new Error("Could not extract a Canvas session cookie from the provided input.");
      }
      if (saved.baseUrl !== settings.baseUrl) {
        settings = { ...settings, baseUrl: saved.baseUrl };
        writeSettingsAtomic(settingsFile, settings);
        state.settings = { ...settings };
      }

      const client = new CanvasClient({ baseUrl: settings.baseUrl });
      try {
        const profile = await client.getProfile(ctx.signal);
        state.auth = toPublicAuthStatus(
          { ...saved, authenticated: true },
          {
            userName: profile.name,
            loginId: profile.login_id ?? profile.primary_email,
          },
        );
        state.lastError = null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        state.auth = toPublicAuthStatus(
          { ...saved, authenticated: false },
          { error: msg },
        );
        state.lastError = msg;
        bumpState();
        throw err;
      }
      return bumpState();
    }),
    ctx.handle("list-courses", async (input) => {
      assertActive();
      if (input !== undefined && input !== null) {
        assertObjectInput(input, "list-courses");
      }
      const refresh = Boolean((input as { refresh?: unknown } | undefined)?.refresh);
      if (!refresh && state.courses.length > 0) {
        await refreshAuthStatus(false);
        return snapshotState();
      }
      return refreshCourses();
    }),
    ctx.handle("detect-exams", async (input) => {
      assertActive();
      const obj = assertObjectInput(input, "detect-exams");
      if (typeof obj.courseId !== "number" || !Number.isInteger(obj.courseId) || obj.courseId <= 0) {
        throw new Error("courseId must be a positive integer.");
      }
      const refresh = Boolean(obj.refresh);
      const key = String(obj.courseId);
      if (!refresh && state.examsByCourse[key]) {
        state.selectedCourseId = obj.courseId;
        return bumpState();
      }
      const { state: nextState } = await refreshExamsForCourse(obj.courseId);
      return nextState;
    }),
    ctx.handle("sync-exam", async (input) => {
      assertActive();
      const obj = assertObjectInput(input, "sync-exam");
      if (
        (typeof obj.course !== "string" && typeof obj.course !== "number") ||
        String(obj.course).trim() === ""
      ) {
        throw new Error("course must be a non-empty course ID, code, or name.");
      }
      if (typeof obj.examQuery !== "string" || !obj.examQuery.trim()) {
        throw new Error("examQuery must be a non-empty string.");
      }
      return executeExamSync({
        course: obj.course,
        examQuery: obj.examQuery.trim(),
        offline: typeof obj.offline === "boolean" ? obj.offline : undefined,
      });
    }),
    ctx.handle("read-brief", async (input) => {
      assertActive();
      const obj = assertObjectInput(input, "read-brief");
      if (typeof obj.briefPath !== "string" || !obj.briefPath.trim()) {
        throw new Error("briefPath must be a non-empty string.");
      }

      const configuredRoot = path.resolve(expandHome(settings.archiveDir));
      const archiveRoot = fs.existsSync(configuredRoot)
        ? fs.realpathSync(configuredRoot)
        : configuredRoot;
      const requested = path.resolve(expandHome(obj.briefPath));

      if (!isPathInsideRoot(requested, configuredRoot) && !isPathInsideRoot(requested, archiveRoot)) {
        throw new Error("Access denied: briefPath must reside inside the configured archive directory.");
      }
      if (!fs.existsSync(requested)) {
        throw new Error(`Brief file not found: ${requested}`);
      }
      const realTarget = fs.realpathSync(requested);
      if (!isPathInsideRoot(realTarget, archiveRoot)) {
        throw new Error("Access denied: resolved briefPath escapes the configured archive directory.");
      }
      if (!fs.statSync(realTarget).isFile()) {
        throw new Error("briefPath must point to a file.");
      }
      return { content: fs.readFileSync(realTarget, "utf8") };
    }),
  ];

  return () => {
    if (disposed) return;
    disposed = true;
    for (const unregister of unregisters.reverse()) {
      unregister();
    }
  };
}

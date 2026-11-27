import type {
  PluginFrontendContext,
  PluginSettingsSchema,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
  DEFAULT_CANVAS_SETTINGS,
  type CanvasPluginState,
  type CanvasStudySettings,
  type SyncProgressNotification,
} from "./frontend/api-types.ts";
import { mountCanvasView, type CanvasViewController } from "./frontend/canvas-view.ts";
import { mountCanvasToolCard } from "./frontend/tool-card.ts";

const CANVAS_STUDY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12.5V17c0 1.66 2.69 3 6 3s6-1.34 6-3v-4.5"/><path d="M22 10v6"/></svg>';

function isCanvasPluginState(value: unknown): value is CanvasPluginState {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as CanvasPluginState).revision === "number" &&
    typeof (value as CanvasPluginState).settings === "object" &&
    typeof (value as CanvasPluginState).auth === "object" &&
    Array.isArray((value as CanvasPluginState).courses)
  );
}

function isSyncProgress(value: unknown): value is SyncProgressNotification {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<SyncProgressNotification>;
  return (
    typeof candidate.courseId === "number" &&
    typeof candidate.examQuery === "string" &&
    typeof candidate.message === "string"
  );
}

function buildSettingsSchema(
  settings: CanvasStudySettings,
  save: <K extends keyof CanvasStudySettings>(
    key: K,
    value: CanvasStudySettings[K],
  ) => Promise<void>,
): PluginSettingsSchema {
  return {
    rows: [
      {
        key: "baseUrl",
        type: "text",
        label: "Canvas Base URL",
        description: "Root URL of your institution's Canvas LMS instance.",
        value: settings.baseUrl,
        validate: value => {
          const trimmed = value.trim();
          if (!trimmed) return "Enter a Canvas base URL.";
          try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
              return "Use an http:// or https:// URL.";
            }
            return undefined;
          } catch {
            return "Enter a valid URL (for example https://colostate.instructure.com).";
          }
        },
        onChange: value => save("baseUrl", value.trim()),
      },
      {
        key: "archiveDir",
        type: "text",
        label: "Archive Directory",
        description: "Local directory where synced Canvas course materials and EXAM_BRIEF.md files are stored.",
        value: settings.archiveDir,
        validate: value =>
          value.includes("\0") ? "Path cannot contain null characters." : undefined,
        onChange: value => save("archiveDir", value.trim()),
      },
      {
        key: "includeCompletedTerms",
        type: "toggle",
        label: "Include Completed Terms",
        description: "Show concluded or past-term Canvas courses in the course selector.",
        value: settings.includeCompletedTerms,
        onChange: value => save("includeCompletedTerms", value),
      },
      {
        key: "maxFileSizeMb",
        type: "number",
        label: "Max File Size (MB)",
        description: "Skip Canvas files larger than this limit when syncing exam packs.",
        value: settings.maxFileSizeMb,
        min: 1,
        max: 2048,
        step: 1,
        validate: value =>
          Number.isInteger(value) && value >= 1
            ? undefined
            : "Enter a whole number of megabytes (1 or greater).",
        onChange: value => save("maxFileSizeMb", value),
      },
      {
        key: "autoRefreshHours",
        type: "number",
        label: "Auto-Refresh Interval (Hours)",
        description: "Hours before cached course and exam lists refresh automatically (0 disables).",
        value: settings.autoRefreshHours,
        min: 0,
        max: 720,
        step: 1,
        validate: value =>
          Number.isInteger(value) && value >= 0
            ? undefined
            : "Enter a whole number of hours (0 or greater).",
        onChange: value => save("autoRefreshHours", value),
      },
    ],
  };
}

export function activate(ctx: PluginFrontendContext): () => void {
  if (ctx.signal.aborted) return () => {};

  let disposed = false;
  let state: CanvasPluginState | null = null;
  let progress: SyncProgressNotification | null = null;
  let refreshing: Promise<CanvasPluginState> | null = null;
  let refreshAgain = false;
  const listeners = new Set<
    (nextState: CanvasPluginState | null, nextProgress: SyncProgressNotification | null) => void
  >();
  const cleanups: Array<() => void> = [];
  let settingsHandle: PluginWidgetHandle<PluginSettingsSchema> | null = null;

  const notifyListeners = () => {
    for (const listener of [...listeners]) {
      listener(state, progress);
    }
  };

  const saveSetting = async <K extends keyof CanvasStudySettings>(
    key: K,
    value: CanvasStudySettings[K],
  ): Promise<void> => {
    const updated = await ctx.call<CanvasPluginState>("save-settings", { [key]: value });
    if (!disposed && !ctx.signal.aborted) {
      controller.publish(updated);
    }
  };

  const controller: CanvasViewController = {
    getState: () => state,
    getProgress: () => progress,
    clearProgress() {
      progress = state?.syncing ?? null;
      notifyListeners();
    },
    subscribe(listener, signal) {
      if (signal.aborted || disposed) return;
      listeners.add(listener);
      signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
      if (state) listener(state, progress);
    },
    publish(next) {
      if (disposed || ctx.signal.aborted) return;
      if (state && next.revision < state.revision) return;
      state = next;
      progress = next.syncing ?? null;
      settingsHandle?.update(buildSettingsSchema(next.settings, saveSetting));
      notifyListeners();
    },
    async refresh() {
      if (disposed || ctx.signal.aborted) {
        throw new Error("Plugin activation is no longer active.");
      }
      if (refreshing) {
        refreshAgain = true;
        return refreshing;
      }
      refreshing = (async () => {
        let latest: CanvasPluginState | null = state;
        do {
          refreshAgain = false;
          const next = await ctx.call<CanvasPluginState>("get-state");
          if (!disposed && !ctx.signal.aborted) {
            controller.publish(next);
          }
          latest = next;
        } while (refreshAgain && !disposed && !ctx.signal.aborted);
        return latest!;
      })().finally(() => {
        refreshing = null;
      });
      return refreshing;
    },
  };

  cleanups.push(
    ctx.registerView({
      id: "canvas-study",
      name: "Canvas Study",
      mount: (container, signal) => mountCanvasView(container, ctx, signal, controller),
    }),
  );

  cleanups.push(
    ctx.registerAction({
      id: "open-canvas-study",
      name: "Canvas Study",
      icon: CANVAS_STUDY_ICON,
      run: () => {
        ctx.app.openView("canvas-study");
      },
    }),
  );

  cleanups.push(
    ctx.placeAction({
      id: "canvas-study-sidebar",
      actionId: "open-canvas-study",
      location: "sidebar",
    }),
  );

  settingsHandle = ctx.registerSettings(
    buildSettingsSchema(DEFAULT_CANVAS_SETTINGS, saveSetting),
  );
  cleanups.push(() => {
    settingsHandle?.dispose();
    settingsHandle = null;
  });

  cleanups.push(
    ctx.registerToolRenderer({
      toolName: "canvas_sync_exam",
      mount: mountCanvasToolCard,
    }),
  );

  cleanups.push(
    ctx.onNotification(event => {
      if (disposed || ctx.signal.aborted) return;
      if (event.topic === "sync-progress" && isSyncProgress(event.data)) {
        progress = event.data;
        notifyListeners();
        return;
      }
      if (event.topic === "state-changed") {
        if (isCanvasPluginState(event.data)) {
          controller.publish(event.data);
        } else {
          void controller.refresh().catch(() => {});
        }
      }
    }),
  );

  if (typeof ctx.onResync === "function") {
    cleanups.push(
      ctx.onResync(() => {
        if (!disposed && !ctx.signal.aborted) {
          void controller.refresh().catch(() => {});
        }
      }),
    );
  }

  void controller.refresh().catch(() => {});

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    ctx.signal.removeEventListener("abort", dispose);
    listeners.clear();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn?.();
    }
  };

  ctx.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

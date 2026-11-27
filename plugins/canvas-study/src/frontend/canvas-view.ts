import type {
  PluginBadgeProps,
  PluginButtonProps,
  PluginFrontendContext,
  PluginMarkdownProps,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
  DEFAULT_CANVAS_SETTINGS,
  type CanvasPluginState,
  type CourseSummary,
  type ExamSummary,
  type SyncExamResult,
  type SyncProgressNotification,
} from "./api-types.ts";
import { openAuthDialog } from "./auth-dialog.ts";

export interface CanvasViewController {
  getState(): CanvasPluginState | null;
  getProgress(): SyncProgressNotification | null;
  clearProgress(): void;
  subscribe(
    listener: (state: CanvasPluginState | null, progress: SyncProgressNotification | null) => void,
    signal: AbortSignal,
  ): void;
  refresh(force?: boolean): Promise<CanvasPluginState>;
  publish(state: CanvasPluginState): void;
}

interface BriefTarget {
  courseId: number;
  briefPath: string;
  courseCode: string;
  examTitle: string;
  syncedAt: string | null;
}

class LifetimeScope {
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly cleanups = new Set<() => void>();
  private readonly parents: AbortSignal[];

  constructor(...parents: AbortSignal[]) {
    this.parents = parents;
    for (const parent of parents) {
      if (parent.aborted) {
        this.dispose();
        return;
      }
      parent.addEventListener("abort", this.dispose, { once: true });
    }
  }

  own(cleanup: () => void): () => void {
    if (this.signal.aborted) cleanup();
    else this.cleanups.add(cleanup);
    return cleanup;
  }

  widget<P>(handle: PluginWidgetHandle<P>): PluginWidgetHandle<P> {
    this.own(() => handle.dispose());
    return handle;
  }

  dispose = (): void => {
    if (this.signal.aborted) return;
    for (const parent of this.parents) {
      parent.removeEventListener("abort", this.dispose);
    }
    this.controller.abort();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.clear();
  };
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatCourseOption(course: CourseSummary): string {
  const gradePart =
    course.currentGrade && course.currentScore !== null
      ? ` (${course.currentGrade} · ${course.currentScore}%)`
      : course.currentGrade
        ? ` (${course.currentGrade})`
        : course.currentScore !== null
          ? ` (${course.currentScore}%)`
          : "";
  return `${course.courseCode} — ${course.name}${gradePart}`;
}

function formatDueDate(dueAt: string | null): string {
  if (!dueAt) return "No due date";
  const parsed = Date.parse(dueAt);
  if (Number.isNaN(parsed)) return dueAt;
  return new Date(parsed).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function buildStudyPrompt(courseCode: string, examTitle: string, briefPath: string): string {
  return `Let's study for ${courseCode} — ${examTitle}.\n\nPlease read my Canvas exam study brief at \`${briefPath}\` first and guide me through the key topics, materials, and any listed uncertainties.`;
}

function mountGuardedButton(
  doc: Document,
  ctx: PluginFrontendContext,
  parent: HTMLElement,
  scope: LifetimeScope,
  props: Omit<PluginButtonProps, "onClick"> & { onClick: () => void | Promise<void> },
): {
  update(next: Partial<PluginButtonProps>): void;
  dispose(): void;
} {
  const slot = el(doc, "span", "cs-button-slot");
  parent.append(slot);
  let pending = false;
  let disabled = Boolean(props.disabled);
  const handle = scope.widget(
    ctx.ui.mountButton(
      slot,
      {
        size: "sm",
        variant: "outline",
        ...props,
        onClick: async () => {
          if (pending || disabled || scope.signal.aborted) return;
          pending = true;
          handle.update({ disabled: true });
          try {
            await props.onClick();
          } finally {
            pending = false;
            if (!scope.signal.aborted) {
              handle.update({ disabled });
            }
          }
        },
      },
      { signal: scope.signal },
    ),
  );
  return {
    update(next) {
      if (Object.hasOwn(next, "disabled")) {
        disabled = Boolean(next.disabled);
      }
      handle.update({ ...next, disabled: pending || disabled });
    },
    dispose() {
      handle.dispose();
    },
  };
}

export function mountCanvasView(
  container: HTMLElement,
  ctx: PluginFrontendContext,
  hostSignal: AbortSignal,
  controller?: CanvasViewController,
): () => void {
  const viewScope = new LifetimeScope(hostSignal, ctx.signal);
  const doc = container.ownerDocument;
  const root = el(doc, "div", "lh-canvas-study cs-root");
  if (viewScope.signal.aborted) return viewScope.dispose;

  let state: CanvasPluginState | null = controller?.getState() ?? null;
  let progress: SyncProgressNotification | null = controller?.getProgress() ?? null;
  let localError: string | null = null;
  let selectedCourseId: number | undefined = state?.selectedCourseId ?? state?.courses[0]?.id;
  let activeBrief: BriefTarget | null = null;
  let loadedBriefKey: string | null = null;
  let loadedBriefContent: string | null = null;
  let briefLoading = false;
  let briefError: string | null = null;
  let sessionNotice: string | null = null;
  let busyAuth = false;
  let busyCourses = false;
  let busyExams = false;
  let busySync = false;

  // Layout containers
  const authCard = el(doc, "section", "cs-card cs-auth-card");
  authCard.setAttribute("aria-label", "Canvas authentication");
  const authTop = el(doc, "div", "cs-row cs-space-between");
  const authHeadingGroup = el(doc, "div", "cs-heading-group");
  const titleEl = el(doc, "h2", "cs-title", "Canvas Study");
  const authBadgeSlot = el(doc, "span", "cs-badge-slot");
  authHeadingGroup.append(titleEl, authBadgeSlot);
  const authActions = el(doc, "div", "cs-actions");
  authTop.append(authHeadingGroup, authActions);
  const authMeta = el(doc, "p", "cs-muted cs-auth-meta");
  authCard.append(authTop, authMeta);

  const progressBanner = el(doc, "div", "cs-status-banner");
  progressBanner.setAttribute("role", "status");
  progressBanner.hidden = true;

  const errorBanner = el(doc, "p", "cs-error cs-error-banner");
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;

  // Courses section
  const coursesCard = el(doc, "section", "cs-card cs-courses-card");
  coursesCard.setAttribute("aria-label", "Courses");
  const coursesHeader = el(doc, "div", "cs-row cs-space-between");
  coursesHeader.append(el(doc, "h3", "cs-section-title", "Courses"));
  const coursesHeaderActions = el(doc, "div", "cs-actions");
  coursesHeader.append(coursesHeaderActions);

  const courseSelectWrap = el(doc, "label", "cs-field cs-course-select-wrap");
  courseSelectWrap.append(el(doc, "span", "cs-label", "Active Course"));
  const courseSelect = el(doc, "select", "cs-select");
  courseSelect.setAttribute("aria-label", "Select course");
  courseSelectWrap.append(courseSelect);
  const courseMeta = el(doc, "p", "cs-muted cs-course-meta");
  coursesCard.append(coursesHeader, courseSelectWrap, courseMeta);

  // Exams + custom query section
  const examsCard = el(doc, "section", "cs-card cs-exams-card");
  examsCard.setAttribute("aria-label", "Exams");
  const examsHeader = el(doc, "div", "cs-row cs-space-between");
  examsHeader.append(el(doc, "h3", "cs-section-title", "Detected Exams"));
  const examsHeaderActions = el(doc, "div", "cs-actions");
  examsHeader.append(examsHeaderActions);

  const customQueryRow = el(doc, "div", "cs-custom-query");
  const customQueryInput = el(doc, "input", "cs-input");
  customQueryInput.type = "text";
  customQueryInput.placeholder = "Custom exam query (e.g. Midterm 2 or Ch 4-6 Quiz)";
  customQueryInput.setAttribute("aria-label", "Custom exam query");

  const offlineLabel = el(doc, "label", "cs-check");
  const offlineCheckbox = el(doc, "input");
  offlineCheckbox.type = "checkbox";
  offlineLabel.append(offlineCheckbox, doc.createTextNode("Offline"));

  const customQueryActionSlot = el(doc, "span", "cs-actions");
  customQueryRow.append(customQueryInput, offlineLabel, customQueryActionSlot);

  const examListContainer = el(doc, "div", "cs-exam-list");
  examsCard.append(examsHeader, customQueryRow, examListContainer);

  // Exam brief preview & study launcher
  const briefCard = el(doc, "section", "cs-card cs-brief-card");
  briefCard.setAttribute("aria-label", "Exam brief");
  const briefHeader = el(doc, "div", "cs-row cs-space-between");
  const briefTitleGroup = el(doc, "div", "cs-brief-heading");
  const briefTitle = el(doc, "h3", "cs-section-title", "Exam Brief");
  const briefPathCode = el(doc, "code", "cs-code-path");
  briefTitleGroup.append(briefTitle, briefPathCode);
  const briefHeaderActions = el(doc, "div", "cs-actions");
  briefHeader.append(briefTitleGroup, briefHeaderActions);

  const sessionNoticeBox = el(doc, "div", "cs-session-notice");
  sessionNoticeBox.hidden = true;
  const briefBody = el(doc, "div", "cs-brief-body");
  briefCard.append(briefHeader, sessionNoticeBox, briefBody);

  root.append(authCard, progressBanner, errorBanner, coursesCard, examsCard, briefCard);
  container.replaceChildren(root);
  viewScope.own(() => root.remove());

  // Persistent handles in top-level sections
  const authBadge: PluginWidgetHandle<PluginBadgeProps> = viewScope.widget(
    ctx.ui.mountBadge(authBadgeSlot, { text: "Checking..." }, { signal: viewScope.signal }),
  );

  let examListScope: LifetimeScope | null = null;
  let briefScope: LifetimeScope | null = null;
  viewScope.own(() => {
    examListScope?.dispose();
    briefScope?.dispose();
  });

  const publishState = (next: CanvasPluginState) => {
    if (viewScope.signal.aborted) return;
    if (controller) {
      controller.publish(next);
    } else {
      state = next;
      if (next.selectedCourseId !== undefined) {
        selectedCourseId = next.selectedCourseId;
      } else if (selectedCourseId === undefined && next.courses.length > 0) {
        selectedCourseId = next.courses[0]!.id;
      }
      renderAll();
    }
  };

  const runAction = async (fn: () => Promise<void>) => {
    localError = null;
    renderBanners();
    try {
      await fn();
    } catch (error) {
      if (!viewScope.signal.aborted) {
        localError = errorMessage(error);
        renderBanners();
      }
    }
  };

  const getSelectedCourse = (): CourseSummary | undefined => {
    const courses = state?.courses ?? [];
    if (!courses.length) return undefined;
    if (selectedCourseId !== undefined) {
      const match = courses.find(course => course.id === selectedCourseId);
      if (match) return match;
    }
    return courses[0];
  };

  const syncExam = async (courseId: number, examQuery: string, offline: boolean) => {
    const trimmed = examQuery.trim();
    if (!trimmed) {
      localError = "Enter an exam name before syncing.";
      renderBanners();
      return;
    }
    busySync = true;
    sessionNotice = null;
    updateControlStates();
    try {
      const response = await ctx.call<{ state: CanvasPluginState; result: SyncExamResult }>("sync-exam", {
        course: courseId,
        examQuery: trimmed,
        ...(offline ? { offline: true } : {}),
      });
      if (viewScope.signal.aborted) return;
      activeBrief = {
        courseId: response.result.course.id,
        briefPath: response.result.briefPath,
        courseCode: response.result.course.code,
        examTitle: response.result.exam.title,
        syncedAt: response.result.exam.syncedAt,
      };
      loadedBriefKey = null;
      publishState(response.state);
      void ensureBriefLoaded();
    } finally {
      busySync = false;
      controller?.clearProgress();
      progress = state?.syncing ?? null;
      if (!viewScope.signal.aborted) {
        renderBanners();
        updateControlStates();
      }
    }
  };

  const ssoButton = mountGuardedButton(doc, ctx, authActions, viewScope, {
    label: "Sign in with CSU Chrome SSO",
    variant: "default",
    onClick: () =>
      runAction(async () => {
        busyAuth = true;
        ssoButton.update({ label: "Signing in..." });
        updateControlStates();
        try {
          const next = await ctx.call<CanvasPluginState>("login-chrome");
          if (!viewScope.signal.aborted) publishState(next);
        } finally {
          busyAuth = false;
          if (!viewScope.signal.aborted) {
            ssoButton.update({ label: "Sign in with CSU Chrome SSO" });
            updateControlStates();
          }
        }
      }),
  });

  const curlButton = mountGuardedButton(doc, ctx, authActions, viewScope, {
    label: "Paste cURL / Cookie",
    variant: "outline",
    onClick: () => {
      openAuthDialog(ctx, viewScope.signal, {
        baseUrl: state?.auth.baseUrl ?? state?.settings.baseUrl ?? DEFAULT_CANVAS_SETTINGS.baseUrl,
        configFile: state?.auth.configFile,
        onConfigured: next => {
          localError = null;
          publishState(next);
        },
      });
    },
  });

  const refreshCoursesButton = mountGuardedButton(doc, ctx, coursesHeaderActions, viewScope, {
    label: "Refresh Courses",
    variant: "outline",
    onClick: () =>
      runAction(async () => {
        busyCourses = true;
        refreshCoursesButton.update({ label: "Refreshing..." });
        updateControlStates();
        try {
          const next = await ctx.call<CanvasPluginState>("list-courses", { refresh: true });
          if (!viewScope.signal.aborted) publishState(next);
        } finally {
          busyCourses = false;
          if (!viewScope.signal.aborted) {
            refreshCoursesButton.update({ label: "Refresh Courses" });
            updateControlStates();
          }
        }
      }),
  });

  const refreshExamsButton = mountGuardedButton(doc, ctx, examsHeaderActions, viewScope, {
    label: "Refresh Exams",
    variant: "outline",
    disabled: true,
    onClick: () =>
      runAction(async () => {
        const course = getSelectedCourse();
        if (!course) return;
        busyExams = true;
        refreshExamsButton.update({ label: "Scanning..." });
        updateControlStates();
        try {
          const next = await ctx.call<CanvasPluginState>("detect-exams", {
            courseId: course.id,
            refresh: true,
          });
          if (!viewScope.signal.aborted) publishState(next);
        } finally {
          busyExams = false;
          if (!viewScope.signal.aborted) {
            refreshExamsButton.update({ label: "Refresh Exams" });
            updateControlStates();
          }
        }
      }),
  });

  const customSyncButton = mountGuardedButton(doc, ctx, customQueryActionSlot, viewScope, {
    label: "Sync Exam Pack",
    variant: "default",
    disabled: true,
    onClick: () =>
      runAction(async () => {
        const course = getSelectedCourse();
        if (!course) throw new Error("Select a course first.");
        await syncExam(course.id, customQueryInput.value, offlineCheckbox.checked);
      }),
  });

  const startStudyButton = mountGuardedButton(doc, ctx, briefHeaderActions, viewScope, {
    label: "Start Study Session",
    variant: "default",
    disabled: true,
    onClick: () =>
      runAction(async () => {
        if (!activeBrief) throw new Error("Sync or select an exam brief first.");
        const title = `${activeBrief.courseCode} — ${activeBrief.examTitle}`;
        const response = await fetch("/api/chats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        });
        if (!response.ok) {
          throw new Error(`Could not create study session (${response.status}).`);
        }
        const created = (await response.json()) as { id?: string };
        if (!created?.id) {
          throw new Error("Study session creation did not return a session ID.");
        }
        const prompt = buildStudyPrompt(
          activeBrief.courseCode,
          activeBrief.examTitle,
          activeBrief.briefPath,
        );
        let copied = false;
        try {
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(prompt);
            copied = true;
          }
        } catch {
          copied = false;
        }
        if (viewScope.signal.aborted) return;
        sessionNotice = copied
          ? `Copied starter study prompt to clipboard:\n${prompt}`
          : `Starter study prompt:\n${prompt}`;
        renderBrief();
        ctx.app.openSession(created.id);
      }),
  });

  courseSelect.addEventListener(
    "change",
    () => {
      const parsedId = Number(courseSelect.value);
      if (!Number.isFinite(parsedId)) return;
      selectedCourseId = parsedId;
      activeBrief = null;
      loadedBriefKey = null;
      loadedBriefContent = null;
      briefError = null;
      sessionNotice = null;
      renderExams();
      renderBrief();
      void runAction(async () => {
        const next = await ctx.call<CanvasPluginState>("detect-exams", {
          courseId: parsedId,
          refresh: false,
        });
        if (!viewScope.signal.aborted) publishState(next);
      });
    },
    { signal: viewScope.signal },
  );

  customQueryInput.addEventListener(
    "keydown",
    event => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const course = getSelectedCourse();
        if (course && !busySync) {
          void runAction(() => syncExam(course.id, customQueryInput.value, offlineCheckbox.checked));
        }
      }
    },
    { signal: viewScope.signal },
  );

  function updateControlStates() {
    const course = getSelectedCourse();
    const syncing = busySync || Boolean(state?.syncing);
    ssoButton.update({ disabled: busyAuth });
    curlButton.update({ disabled: busyAuth });
    refreshCoursesButton.update({ disabled: busyCourses });
    refreshExamsButton.update({ disabled: !course || busyExams || syncing });
    customSyncButton.update({ disabled: !course || syncing });
    startStudyButton.update({ disabled: !activeBrief });
    courseSelect.disabled = busyCourses || (state?.courses.length ?? 0) === 0;
  }

  function renderAuth() {
    const auth = state?.auth;
    if (!auth) {
      authBadge.update({ text: "Loading...", color: undefined });
      authMeta.textContent = "Loading Canvas session status...";
      return;
    }
    if (auth.authenticated) {
      authBadge.update({ text: "Connected", color: "var(--lh-success)" });
      const who =
        auth.userName && auth.loginId
          ? `${auth.userName} (${auth.loginId})`
          : auth.userName ?? auth.loginId ?? "Canvas User";
      authMeta.textContent = `${who} · ${auth.authMode} · ${auth.baseUrl}`;
    } else {
      authBadge.update({ text: "Expired or Signed Out", color: "var(--lh-warning)" });
      const reason = auth.error ? `${auth.error} · ` : "";
      authMeta.textContent = `${reason}${auth.baseUrl}`;
    }
  }

  function renderBanners() {
    const activeSync = progress ?? state?.syncing ?? null;
    if (activeSync) {
      progressBanner.hidden = false;
      progressBanner.textContent = `${activeSync.examQuery}: ${activeSync.message}`;
    } else {
      progressBanner.hidden = true;
      progressBanner.textContent = "";
    }

    const err = localError ?? state?.lastError ?? null;
    if (err) {
      errorBanner.hidden = false;
      errorBanner.textContent = err;
    } else {
      errorBanner.hidden = true;
      errorBanner.textContent = "";
    }
  }

  function renderCourses() {
    const courses = state?.courses ?? [];
    const current = getSelectedCourse();
    if (current) selectedCourseId = current.id;

    courseSelect.replaceChildren();
    if (!courses.length) {
      const placeholder = el(doc, "option", undefined, "No courses loaded");
      placeholder.value = "";
      courseSelect.append(placeholder);
      courseSelect.disabled = true;
      courseMeta.textContent =
        "Sign in with CSU Chrome SSO or paste a cURL/cookie, then refresh courses.";
      return;
    }

    for (const course of courses) {
      const opt = el(doc, "option", undefined, formatCourseOption(course));
      opt.value = String(course.id);
      if (current && course.id === current.id) opt.selected = true;
      courseSelect.append(opt);
    }
    courseSelect.disabled = busyCourses;

    if (current) {
      const parts = [current.courseCode, current.name];
      if (current.term) parts.push(current.term);
      if (current.currentGrade) parts.push(`Grade: ${current.currentGrade}`);
      if (current.currentScore !== null) parts.push(`Score: ${current.currentScore}%`);
      if (current.lastSyncedAt) parts.push(`Last synced: ${formatDueDate(current.lastSyncedAt)}`);
      courseMeta.textContent = parts.join(" · ");
    }
  }

  function ensureBriefSelectionFromExams(course: CourseSummary, exams: ExamSummary[]) {
    if (activeBrief && activeBrief.courseId === course.id) {
      const stillMatches = exams.find(e => e.briefPath === activeBrief!.briefPath);
      if (stillMatches) {
        activeBrief = {
          courseId: course.id,
          briefPath: stillMatches.briefPath!,
          courseCode: course.courseCode,
          examTitle: stillMatches.title,
          syncedAt: stillMatches.syncedAt,
        };
      }
      return;
    }
    const firstSynced = exams.find(exam => Boolean(exam.briefPath));
    if (firstSynced?.briefPath) {
      activeBrief = {
        courseId: course.id,
        briefPath: firstSynced.briefPath,
        courseCode: course.courseCode,
        examTitle: firstSynced.title,
        syncedAt: firstSynced.syncedAt,
      };
    } else {
      activeBrief = null;
    }
  }

  function renderExams() {
    examListScope?.dispose();
    examListScope = new LifetimeScope(viewScope.signal);
    examListContainer.replaceChildren();

    const course = getSelectedCourse();
    if (!course) {
      examListContainer.append(
        el(doc, "p", "cs-muted", "Select a course to view detected exams or sync a custom exam pack."),
      );
      return;
    }

    const exams = state?.examsByCourse[String(course.id)] ?? [];
    ensureBriefSelectionFromExams(course, exams);

    if (!exams.length) {
      examListContainer.append(
        el(
          doc,
          "p",
          "cs-muted",
          "No upcoming exams detected automatically. Use the custom exam query above to sync any exam by name.",
        ),
      );
      return;
    }

    const list = el(doc, "ul", "cs-exam-items");
    for (const exam of exams) {
      const item = el(doc, "li", "cs-exam-item");
      if (activeBrief?.briefPath && activeBrief.briefPath === exam.briefPath) {
        item.classList.add("cs-exam-item-active");
      }

      const info = el(doc, "div", "cs-exam-info");
      const titleRow = el(doc, "div", "cs-exam-title-row");
      titleRow.append(el(doc, "span", "cs-exam-title", exam.title));
      const badgeSlot = el(doc, "span", "cs-badge-slot");
      titleRow.append(badgeSlot);
      const isSynced = Boolean(exam.syncedAt || exam.briefPath);
      examListScope.widget(
        ctx.ui.mountBadge(
          badgeSlot,
          isSynced
            ? { text: "Synced", color: "var(--lh-success)" }
            : { text: "Not Synced" },
          { signal: examListScope.signal },
        ),
      );

      const metaParts = [exam.sourceKind, formatDueDate(exam.dueAt)];
      if (exam.pointsPossible !== null) metaParts.push(`${exam.pointsPossible} pts`);
      if (exam.syncedAt) metaParts.push(`Synced ${formatDueDate(exam.syncedAt)}`);
      info.append(titleRow, el(doc, "div", "cs-muted cs-exam-meta", metaParts.join(" · ")));

      const itemActions = el(doc, "div", "cs-actions cs-exam-actions");
      mountGuardedButton(doc, ctx, itemActions, examListScope, {
        label: isSynced ? "Re-sync Exam Pack" : "Sync Exam Pack",
        variant: "outline",
        disabled: busySync || Boolean(state?.syncing),
        onClick: () => runAction(() => syncExam(course.id, exam.title, offlineCheckbox.checked)),
      });

      if (exam.briefPath) {
        mountGuardedButton(doc, ctx, itemActions, examListScope, {
          label: "Preview Brief",
          variant: "ghost",
          onClick: () => {
            activeBrief = {
              courseId: course.id,
              briefPath: exam.briefPath!,
              courseCode: course.courseCode,
              examTitle: exam.title,
              syncedAt: exam.syncedAt,
            };
            sessionNotice = null;
            renderExams();
            renderBrief();
            void ensureBriefLoaded();
          },
        });
      }

      item.append(info, itemActions);
      list.append(item);
    }
    examListContainer.append(list);
  }

  async function ensureBriefLoaded() {
    if (!activeBrief) {
      loadedBriefKey = null;
      loadedBriefContent = null;
      briefLoading = false;
      briefError = null;
      renderBrief();
      return;
    }
    const target = activeBrief;
    const key = `${target.briefPath}::${target.syncedAt ?? ""}`;
    if (loadedBriefKey === key && loadedBriefContent !== null) {
      renderBrief();
      return;
    }
    briefLoading = true;
    briefError = null;
    renderBrief();
    try {
      const result = await ctx.call<{ content: string }>("read-brief", {
        briefPath: target.briefPath,
      });
      if (viewScope.signal.aborted) return;
      if (
        !activeBrief ||
        activeBrief.briefPath !== target.briefPath ||
        (activeBrief.syncedAt ?? "") !== (target.syncedAt ?? "")
      ) {
        return;
      }
      loadedBriefKey = key;
      loadedBriefContent = result.content;
    } catch (error) {
      if (!viewScope.signal.aborted) {
        briefError = errorMessage(error);
      }
    } finally {
      briefLoading = false;
      if (!viewScope.signal.aborted) renderBrief();
    }
  }

  function renderBrief() {
    briefScope?.dispose();
    briefScope = new LifetimeScope(viewScope.signal);
    briefBody.replaceChildren();

    if (sessionNotice) {
      sessionNoticeBox.hidden = false;
      sessionNoticeBox.textContent = sessionNotice;
    } else {
      sessionNoticeBox.hidden = true;
      sessionNoticeBox.textContent = "";
    }

    if (!activeBrief) {
      briefPathCode.textContent = "";
      briefBody.append(
        el(
          doc,
          "p",
          "cs-muted",
          "Sync an exam pack to preview EXAM_BRIEF.md and launch a study session.",
        ),
      );
      updateControlStates();
      return;
    }

    briefPathCode.textContent = activeBrief.briefPath;
    updateControlStates();

    if (briefLoading) {
      briefBody.append(el(doc, "p", "cs-muted", "Loading exam brief..."));
      return;
    }
    if (briefError) {
      const err = el(doc, "p", "cs-error", briefError);
      err.setAttribute("role", "alert");
      briefBody.append(err);
      return;
    }
    if (loadedBriefContent !== null) {
      const mdSlot = el(doc, "div", "cs-markdown");
      briefBody.append(mdSlot);
      briefScope.widget(
        ctx.ui.mountMarkdown(mdSlot, { text: loadedBriefContent }, { signal: briefScope.signal }),
      );
    }
  }

  function renderAll() {
    if (viewScope.signal.aborted) return;
    renderAuth();
    renderBanners();
    renderCourses();
    renderExams();
    renderBrief();
    updateControlStates();
    void ensureBriefLoaded();
  }

  if (controller) {
    controller.subscribe((nextState, nextProgress) => {
      state = nextState;
      progress = nextProgress;
      if (nextState?.selectedCourseId !== undefined) {
        selectedCourseId = nextState.selectedCourseId;
      } else if (selectedCourseId === undefined && nextState?.courses.length) {
        selectedCourseId = nextState.courses[0]!.id;
      }
      renderAll();
    }, viewScope.signal);
    if (!state) {
      void controller.refresh().catch(error => {
        if (!viewScope.signal.aborted) {
          localError = errorMessage(error);
          renderBanners();
        }
      });
    } else {
      renderAll();
    }
  } else {
    renderAll();
    void runAction(async () => {
      const next = await ctx.call<CanvasPluginState>("get-state");
      if (!viewScope.signal.aborted) publishState(next);
    });
  }

  return viewScope.dispose;
}

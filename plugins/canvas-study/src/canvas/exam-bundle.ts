import fs from "node:fs";
import path from "node:path";
import type { CourseSummary, ExamSummary, SyncExamResult } from "../shared/contracts.ts";
import { CanvasAuthExpiredError, CanvasClient, expandHome, sanitizeName } from "./client.ts";
import { ANSWER_KEY_DIR_NAME, answerKeyMatch } from "./answer-keys.ts";
import { generateCompanionMarkdown } from "./converters.ts";
import {
  detectCourseExams,
  resolveExamScope,
  type CanvasAnnouncement,
  type CanvasAssignment,
  type CanvasCalendarEvent,
  type CanvasCourse,
  type CanvasFile,
  type CanvasFolder,
  type CanvasModule,
  type CanvasPage,
  type CanvasQuiz,
  type CourseBundle,
  type DetectedExam,
  type ExamScopeResolution,
} from "./exam-scope.ts";
import { extractCanvasReferences, htmlToMarkdown } from "./html-links.ts";

export interface LocalCourseSnapshot {
  courseDir: string;
  rawDir: string;
  course: CanvasCourse;
}

interface FileSyncCacheEntry {
  id: number;
  size: number | null;
  updated_at: string | null;
}

interface ScopedFileRecord {
  id: number;
  name: string;
  rank: "essential" | "helpful";
  reason: string;
  size: number | null;
  updatedAt: string | null;
  folderPath: string;
  localPath: string | null;
  companionMarkdownPath: string | null;
  downloadStatus: string;
  /** True when quarantined under `_answer-keys/`: withheld from study agents and EXAM_BRIEF.md file lists. */
  answerKey: boolean;
}

function readJsonIfExists<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
    }
  } catch {
    // Ignore malformed JSON cache/snapshot.
  }
  return fallback;
}

export function extractScoreSummary(course: Partial<CanvasCourse>): {
  currentScore: number | null;
  currentGrade: string | null;
} {
  const enrollments = Array.isArray(course.enrollments) ? course.enrollments : [];
  const studentEnrollment =
    enrollments.find((e) => e.type === "student" || e.role === "StudentEnrollment") ?? enrollments[0];
  if (!studentEnrollment) {
    return { currentScore: null, currentGrade: null };
  }
  return {
    currentScore: studentEnrollment.computed_current_score ?? null,
    currentGrade: studentEnrollment.computed_current_grade ?? null,
  };
}

export function formatCourseFolderName(course: Partial<CanvasCourse>): string {
  const termName = course.term?.name ? sanitizeName(course.term.name) : "";
  const code = sanitizeName(course.course_code || course.name || `Course-${course.id ?? "unknown"}`);
  const title = sanitizeName(course.name || "");
  const base = title && !code.toLowerCase().includes(title.toLowerCase()) ? `${code} - ${title}` : code;
  return termName && !base.toLowerCase().includes(termName.toLowerCase())
    ? sanitizeName(`${termName} - ${base}`)
    : base;
}

export function findLocalCourseSnapshots(archiveDir: string): LocalCourseSnapshot[] {
  const destRoot = path.resolve(expandHome(archiveDir));
  const coursesRoot = path.join(destRoot, "Courses");
  if (!fs.existsSync(coursesRoot)) return [];

  const snapshots: LocalCourseSnapshot[] = [];
  for (const entry of fs.readdirSync(coursesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const courseDir = path.join(coursesRoot, entry.name);
    const rawDir = path.join(courseDir, "_raw");
    const courseJsonPath = path.join(rawDir, "course.json");
    if (fs.existsSync(courseJsonPath)) {
      const course = readJsonIfExists<CanvasCourse | null>(courseJsonPath, null);
      if (course?.id) {
        snapshots.push({ courseDir, rawDir, course });
      }
    }
  }
  return snapshots;
}

export function loadLocalCourseBundle(courseDir: string): CourseBundle {
  const rawDir = path.join(courseDir, "_raw");
  const course = readJsonIfExists<CanvasCourse | null>(path.join(rawDir, "course.json"), null);
  if (!course) {
    throw new Error(`No local _raw/course.json snapshot found in ${courseDir}`);
  }

  if (!course.syllabus_body && fs.existsSync(path.join(rawDir, "syllabus.html"))) {
    course.syllabus_body = fs.readFileSync(path.join(rawDir, "syllabus.html"), "utf8");
  }

  const modules = readJsonIfExists<CanvasModule[]>(path.join(rawDir, "modules.json"), []);
  const assignments = readJsonIfExists<CanvasAssignment[]>(path.join(rawDir, "assignments.json"), []);
  const announcements = readJsonIfExists<CanvasAnnouncement[]>(path.join(rawDir, "announcements.json"), []);
  const studyPagesFull = readJsonIfExists<CanvasPage[] | null>(path.join(rawDir, "pages_full.json"), null);
  const keyPagesFull = readJsonIfExists<CanvasPage[]>(rawAnswerKeyPagesPath(rawDir), []);
  const pagesFull =
    Array.isArray(studyPagesFull) || (Array.isArray(keyPagesFull) && keyPagesFull.length > 0)
      ? [...(Array.isArray(studyPagesFull) ? studyPagesFull : []), ...(Array.isArray(keyPagesFull) ? keyPagesFull : [])]
      : null;
  const pagesIndex = readJsonIfExists<CanvasPage[]>(path.join(rawDir, "pages_index.json"), []);
  const files = readJsonIfExists<CanvasFile[]>(path.join(rawDir, "files.json"), []);
  const folders = readJsonIfExists<CanvasFolder[]>(path.join(rawDir, "folders.json"), []);
  const quizzes = readJsonIfExists<CanvasQuiz[]>(path.join(rawDir, "quizzes.json"), []);
  const calendarEvents = readJsonIfExists<CanvasCalendarEvent[]>(path.join(rawDir, "calendar_events.json"), []);

  const pages = Array.isArray(pagesFull) && pagesFull.length > 0 ? pagesFull : pagesIndex;
  return {
    course,
    modules: Array.isArray(modules) ? modules : [],
    assignments: Array.isArray(assignments) ? assignments : [],
    quizzes: Array.isArray(quizzes) ? quizzes : [],
    announcements: Array.isArray(announcements) ? announcements : [],
    pages: Array.isArray(pages) ? pages : [],
    files: Array.isArray(files) ? files : [],
    folders: Array.isArray(folders) ? folders : [],
    calendarEvents: Array.isArray(calendarEvents) ? calendarEvents : [],
  };
}

function normalizeCourseText(str: string): string {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function matchesCourseQuery(
  course: { id: number; course_code?: string; name?: string },
  query: string | number,
): boolean {
  const cleaned = String(query ?? "").trim();
  if (!cleaned) return false;
  if (String(course.id) === cleaned) return true;
  const lower = cleaned.toLowerCase();
  const code = String(course.course_code || "");
  const name = String(course.name || "");
  if (code.toLowerCase().includes(lower) || name.toLowerCase().includes(lower)) return true;

  const normQuery = normalizeCourseText(cleaned);
  if (!normQuery) return false;
  const normHaystack = normalizeCourseText(`${code} ${name}`);
  if (normHaystack.includes(normQuery)) return true;
  const compactQuery = normQuery.replace(/\s+/g, "");
  const compactHaystack = normHaystack.replace(/\s+/g, "");
  if (compactQuery && compactHaystack.includes(compactQuery)) return true;
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => normHaystack.includes(t));
}

export function matchCourseFromList<T extends { id: number; course_code?: string; name?: string }>(
  courses: T[],
  query: string | number,
): T | null {
  const cleaned = String(query ?? "").trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  return (
    courses.find((c) => String(c.id) === cleaned) ??
    courses.find((c) => c.course_code && c.course_code.toLowerCase() === lower) ??
    courses.find((c) => c.course_code && c.course_code.toLowerCase().includes(lower)) ??
    courses.find((c) => c.name && c.name.toLowerCase().includes(lower)) ??
    courses.find((c) => matchesCourseQuery(c, cleaned)) ??
    null
  );
}

function buildFolderMap(folders: CanvasFolder[] = []): Map<number, string> {
  const folderMap = new Map<number, string>();
  for (const f of folders) {
    if (f?.id) {
      const rel = String(f.full_name || f.name || "")
        .replace(/^course files\/?/i, "")
        .split("/")
        .filter(Boolean)
        .map((seg) => sanitizeName(seg))
        .join("/");
      folderMap.set(f.id, rel);
    }
  }
  return folderMap;
}

async function runConcurrent<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const queue = items.entries();
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (const [idx, item] of queue) {
      await worker(item, idx);
    }
  });
  await Promise.all(workers);
}

async function resolveSingleFile(
  client: CanvasClient,
  courseId: number,
  fileId: number,
  signal?: AbortSignal,
): Promise<CanvasFile | null> {
  const direct = await client.safeRequestJson<CanvasFile>(`files/${fileId}`, {}, signal);
  if (direct.authExpired) throw new CanvasAuthExpiredError(direct.error);
  if (direct.ok && direct.data?.id) return direct.data;

  const scoped = await client.safeRequestJson<CanvasFile>(`courses/${courseId}/files/${fileId}`, {}, signal);
  if (scoped.authExpired) throw new CanvasAuthExpiredError(scoped.error);
  if (scoped.ok && scoped.data?.id) return scoped.data;

  return null;
}

function writePageMarkdown(pagesDir: string, fullPage: CanvasPage): string | null {
  if (!fullPage) return null;
  const pageTitle = sanitizeName(fullPage.title || fullPage.url || "page");
  const mdContent = [
    "---",
    `title: "${pageTitle.replace(/"/g, '\\"')}"`,
    `url_slug: "${String(fullPage.url || "").replace(/"/g, '\\"')}"`,
    `updated_at: "${fullPage.updated_at || ""}"`,
    "type: canvas-page",
    "---",
    "",
    `# ${fullPage.title || pageTitle}`,
    "",
    htmlToMarkdown(fullPage.body || ""),
    "",
  ].join("\n");
  fs.mkdirSync(pagesDir, { recursive: true });
  const outPath = path.join(pagesDir, `${pageTitle}.md`);
  fs.writeFileSync(outPath, mdContent, "utf8");
  return outPath;
}

function pageKey(p: CanvasPage): string {
  return p.url || p.title || "";
}

/** Answer-key page bodies from the raw snapshot live here, never in `_raw/pages_full.json`. */
function rawAnswerKeyPagesPath(rawDir: string): string {
  return path.join(rawDir, ANSWER_KEY_DIR_NAME, "pages_full.json");
}

function isAnswerKeyPage(p: CanvasPage): boolean {
  return answerKeyMatch({ title: p.title || p.url }) !== null;
}

/**
 * Write the raw page snapshot so study agents can grep `_raw/` safely:
 * answer-key pages (with bodies) go to `_raw/_answer-keys/pages_full.json`,
 * everything else to `_raw/pages_full.json`. Existing quarantined pages are
 * kept unless the same page is present in `pages`.
 */
export function writeRawPages(rawDir: string, pages: CanvasPage[]): void {
  const keyPath = rawAnswerKeyPagesPath(rawDir);
  const previousKeys = readJsonIfExists<CanvasPage[]>(keyPath, []);
  const study = pages.filter((p) => !isAnswerKeyPage(p));
  const fresh = pages.filter(isAnswerKeyPage);
  const freshKeys = new Set(fresh.map(pageKey));
  const keys = [...(Array.isArray(previousKeys) ? previousKeys : []).filter((p) => !freshKeys.has(pageKey(p))), ...fresh];
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, "pages_full.json"), JSON.stringify(study, null, 2));
  if (keys.length > 0) {
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, JSON.stringify(keys, null, 2));
  }
}

function moveOne(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) fs.rmSync(src, { force: true });
  else fs.renameSync(src, dest);
}

/** Move a key (and its companion .md) from a study folder, or the course-wide quarantine, into the exam quarantine. */
function moveIntoQuarantine(sources: string[], to: string): void {
  for (const from of sources) {
    moveOne(from, to);
    moveOne(`${from}.md`, `${to}.md`);
  }
}

function walkFilesSync(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === ANSWER_KEY_DIR_NAME) continue;
      out.push(...walkFilesSync(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Course-wide sweep run on every sync: re-quarantines answer keys left in
 * study folders by syncs made before quarantine existed (or outside the
 * current exam's scope). Files/ and Pages/ entries move to
 * `<course>/_answer-keys/{Files,Pages}/`; answer-key bodies in
 * `_raw/pages_full.json` move to `_raw/_answer-keys/pages_full.json`.
 * Returns the names it moved.
 */
export function sweepCourseAnswerKeys(courseDir: string): string[] {
  const moved: string[] = [];
  const courseQuarantine = path.join(courseDir, ANSWER_KEY_DIR_NAME);
  const filesDir = path.join(courseDir, "Files");
  for (const file of walkFilesSync(filesDir)) {
    const rel = path.relative(filesDir, file);
    const folder = path.dirname(rel) === "." ? "" : path.dirname(rel).split(path.sep).join("/");
    if (answerKeyMatch({ display_name: path.basename(file), folderPath: folder }) === null) continue;
    moveOne(file, path.join(courseQuarantine, "Files", rel));
    moved.push(path.basename(file));
  }
  const pagesDir = path.join(courseDir, "Pages");
  for (const file of walkFilesSync(pagesDir)) {
    const title = path.basename(file).replace(/\.md$/i, "");
    if (answerKeyMatch({ title }) === null) continue;
    moveOne(file, path.join(courseQuarantine, "Pages", path.relative(pagesDir, file)));
    moved.push(`${title} (wiki page)`);
  }
  const rawDir = path.join(courseDir, "_raw");
  const rawPages = readJsonIfExists<CanvasPage[] | null>(path.join(rawDir, "pages_full.json"), null);
  if (Array.isArray(rawPages) && rawPages.some(isAnswerKeyPage)) writeRawPages(rawDir, rawPages);
  return moved;
}

async function resolveCourseReferencesAndFiles(
  client: CanvasClient,
  course: CanvasCourse,
  bundle: {
    modules: CanvasModule[];
    assignments: CanvasAssignment[];
    quizzes: CanvasQuiz[];
    announcements: CanvasAnnouncement[];
    pages: CanvasPage[];
    files: CanvasFile[];
  },
  signal?: AbortSignal,
): Promise<{ files: CanvasFile[]; pages: CanvasPage[]; unresolvedFileIds: number[] }> {
  const courseId = course.id;
  const fileMap = new Map<number, CanvasFile>();
  for (const fileObj of bundle.files) {
    if (fileObj?.id) fileMap.set(Number(fileObj.id), fileObj);
  }

  for (const mod of bundle.modules) {
    const items = Array.isArray(mod.items) ? mod.items : [];
    for (const item of items) {
      if (item.type === "File" && item.content_id && !fileMap.has(Number(item.content_id))) {
        const resolved = await resolveSingleFile(client, courseId, item.content_id, signal);
        if (resolved) fileMap.set(Number(resolved.id), resolved);
      }
    }
  }

  const pageMap = new Map<string, CanvasPage>();
  for (const p of bundle.pages) {
    if (!p?.url) continue;
    if (typeof p.body === "string") {
      pageMap.set(p.url, p);
      continue;
    }
    const detail = await client.safeRequestJson<CanvasPage>(
      `courses/${courseId}/pages/${encodeURIComponent(p.url)}`,
      {},
      signal,
    );
    if (detail.authExpired) throw new CanvasAuthExpiredError(detail.error);
    if (detail.ok && detail.data) {
      pageMap.set(detail.data.url || p.url, detail.data);
    } else {
      pageMap.set(p.url, p);
    }
  }

  const discoveredFileIds = new Set<number>();
  const discoveredPageSlugs = new Set<string>();

  const scanSources = (sources: Array<string | null | undefined>) => {
    for (const html of sources) {
      const refs = extractCanvasReferences(html, courseId);
      for (const fid of refs.fileIds) discoveredFileIds.add(fid);
      for (const slug of refs.pageSlugs) discoveredPageSlugs.add(slug);
    }
  };

  scanSources([
    course.syllabus_body,
    ...bundle.assignments.map((a) => a.description),
    ...bundle.quizzes.map((q) => q.description),
    ...bundle.announcements.map((a) => a.message),
    ...Array.from(pageMap.values()).map((p) => p.body),
  ]);

  const newlyFetchedPageBodies: string[] = [];
  for (const slug of discoveredPageSlugs) {
    if (pageMap.has(slug)) continue;
    const detail = await client.safeRequestJson<CanvasPage>(
      `courses/${courseId}/pages/${encodeURIComponent(slug)}`,
      {},
      signal,
    );
    if (detail.authExpired) throw new CanvasAuthExpiredError(detail.error);
    if (detail.ok && detail.data) {
      pageMap.set(detail.data.url || slug, detail.data);
      if (detail.data.body) newlyFetchedPageBodies.push(detail.data.body);
    }
  }
  if (newlyFetchedPageBodies.length > 0) {
    scanSources(newlyFetchedPageBodies);
  }

  const unresolvedFileIds: number[] = [];
  for (const fid of discoveredFileIds) {
    if (fileMap.has(fid)) continue;
    const resolved = await resolveSingleFile(client, courseId, fid, signal);
    if (resolved) {
      fileMap.set(Number(resolved.id), resolved);
    } else {
      unresolvedFileIds.push(fid);
    }
  }

  return {
    files: Array.from(fileMap.values()),
    pages: Array.from(pageMap.values()),
    unresolvedFileIds,
  };
}

function readFileSyncCache(rawDir: string): Record<string, FileSyncCacheEntry> {
  return readJsonIfExists<Record<string, FileSyncCacheEntry>>(
    path.join(rawDir, ".file-sync-cache.json"),
    {},
  );
}

function writeFileSyncCache(rawDir: string, cache: Record<string, FileSyncCacheEntry>): void {
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, ".file-sync-cache.json"), JSON.stringify(cache, null, 2), "utf8");
}

function mapSourceKind(sources: DetectedExam["sources"]): ExamSummary["sourceKind"] {
  const first = sources[0];
  if (first === "assignment") return "assignment";
  if (first === "quiz") return "quiz";
  if (first === "calendar_event") return "calendar";
  if (first === "module") return "module";
  return "syllabus";
}

export function toExamSummary(exam: DetectedExam, courseDir: string | null): ExamSummary {
  let briefPath: string | null = null;
  let syncedAt: string | null = null;

  if (courseDir) {
    const candidateBrief = path.join(courseDir, "_exams", exam.slug, "EXAM_BRIEF.md");
    const candidateManifest = path.join(courseDir, "_exams", exam.slug, "exam-manifest.json");
    if (fs.existsSync(candidateBrief)) {
      briefPath = candidateBrief;
      const manifest = readJsonIfExists<{ generatedAt?: string } | null>(candidateManifest, null);
      if (manifest?.generatedAt) {
        syncedAt = manifest.generatedAt;
      } else {
        try {
          syncedAt = fs.statSync(candidateBrief).mtime.toISOString();
        } catch {
          syncedAt = null;
        }
      }
    }
  }

  return {
    id: exam.id,
    slug: exam.slug,
    title: exam.title,
    dueAt: exam.dueAt,
    pointsPossible: exam.pointsPossible,
    sourceKind: mapSourceKind(exam.sources),
    syncedAt,
    briefPath,
  };
}

export function toCourseSummary(
  course: CanvasCourse,
  snapshot: LocalCourseSnapshot | null,
): CourseSummary {
  const score = extractScoreSummary(course);
  let lastSyncedAt: string | null = null;
  if (snapshot) {
    const courseJson = path.join(snapshot.rawDir, "course.json");
    try {
      lastSyncedAt = fs.statSync(courseJson).mtime.toISOString();
    } catch {
      lastSyncedAt = null;
    }
  }

  return {
    id: course.id,
    courseCode: course.course_code || "",
    name: course.name,
    term: course.term?.name ?? null,
    currentScore: score.currentScore,
    currentGrade: score.currentGrade,
    archivedDir: snapshot?.courseDir ?? null,
    lastSyncedAt,
  };
}

async function fetchLiveCourseBundle(
  client: CanvasClient,
  targetCourse: CanvasCourse,
  rawDir: string,
  signal?: AbortSignal,
): Promise<{ bundle: CourseBundle; unresolvedFileIds: number[] }> {
  const courseId = targetCourse.id;
  const [
    modulesRes,
    assignmentsRes,
    announcementsRes,
    pagesRes,
    filesRes,
    foldersRes,
    quizzesRes,
    calendarEventsRes,
  ] = await Promise.all([
    client.safeGetPaginated<CanvasModule>(`courses/${courseId}/modules`, { include: ["items", "content_details"] }, signal),
    client.safeGetPaginated<CanvasAssignment>(`courses/${courseId}/assignments`, { include: ["submission"] }, signal),
    client.safeGetPaginated<CanvasAnnouncement>(`courses/${courseId}/discussion_topics`, { only_announcements: true }, signal),
    client.safeGetPaginated<CanvasPage>(`courses/${courseId}/pages`, {}, signal),
    client.safeGetPaginated<CanvasFile>(`courses/${courseId}/files`, {}, signal),
    client.safeGetPaginated<CanvasFolder>(`courses/${courseId}/folders`, {}, signal),
    client.safeGetPaginated<CanvasQuiz>(`courses/${courseId}/quizzes`, {}, signal),
    client.safeGetPaginated<CanvasCalendarEvent>("calendar_events", { context_codes: [`course_${courseId}`], all_events: true }, signal),
  ]);

  const authExpiredRes = [
    modulesRes,
    assignmentsRes,
    announcementsRes,
    pagesRes,
    filesRes,
    foldersRes,
    quizzesRes,
    calendarEventsRes,
  ].find((r) => r.authExpired);

  if (authExpiredRes) {
    throw new CanvasAuthExpiredError(authExpiredRes.error);
  }

  const resolvedRefs = await resolveCourseReferencesAndFiles(
    client,
    targetCourse,
    {
      modules: modulesRes.data,
      assignments: assignmentsRes.data,
      quizzes: quizzesRes.data,
      announcements: announcementsRes.data,
      pages: pagesRes.data,
      files: filesRes.data,
    },
    signal,
  );

  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, "course.json"), JSON.stringify(targetCourse, null, 2));
  fs.writeFileSync(path.join(rawDir, "modules.json"), JSON.stringify(modulesRes.data, null, 2));
  fs.writeFileSync(path.join(rawDir, "assignments.json"), JSON.stringify(assignmentsRes.data, null, 2));
  fs.writeFileSync(path.join(rawDir, "announcements.json"), JSON.stringify(announcementsRes.data, null, 2));
  fs.writeFileSync(
    path.join(rawDir, "pages_index.json"),
    JSON.stringify(
      pagesRes.data.map((p) => (isAnswerKeyPage(p) ? { ...p, body: undefined } : p)),
      null,
      2,
    ),
  );
  writeRawPages(rawDir, resolvedRefs.pages);
  fs.writeFileSync(path.join(rawDir, "files.json"), JSON.stringify(resolvedRefs.files, null, 2));
  fs.writeFileSync(path.join(rawDir, "folders.json"), JSON.stringify(foldersRes.data, null, 2));
  fs.writeFileSync(path.join(rawDir, "quizzes.json"), JSON.stringify(quizzesRes.data, null, 2));
  fs.writeFileSync(path.join(rawDir, "calendar_events.json"), JSON.stringify(calendarEventsRes.data, null, 2));
  if (targetCourse.syllabus_body) {
    fs.writeFileSync(path.join(rawDir, "syllabus.html"), targetCourse.syllabus_body);
  }

  return {
    bundle: {
      course: targetCourse,
      modules: modulesRes.data,
      assignments: assignmentsRes.data,
      quizzes: quizzesRes.data,
      announcements: announcementsRes.data,
      pages: resolvedRefs.pages,
      files: resolvedRefs.files,
      folders: foldersRes.data,
      calendarEvents: calendarEventsRes.data,
    },
    unresolvedFileIds: resolvedRefs.unresolvedFileIds,
  };
}

function formatExamBriefMarkdown(params: {
  course: CanvasCourse;
  courseDir: string;
  resolution: ExamScopeResolution;
  fileRecords: ScopedFileRecord[];
  pagePaths: Map<string, string>;
  answerKeyPageIds: Set<string>;
  sweptAnswerKeys: string[];
  mode: string;
  generatedAt: string;
}): string {
  const { course, courseDir, resolution, pagePaths, answerKeyPageIds, mode, generatedAt } = params;
  const fileRecords = params.fileRecords.filter((f) => !f.answerKey);
  const quarantinedFiles = params.fileRecords.filter((f) => f.answerKey);
  const studyPages = resolution.pages.filter((p) => !answerKeyPageIds.has(pageKey(p)));
  const quarantinedPages = resolution.pages.filter((p) => answerKeyPageIds.has(pageKey(p)));
  const {
    exam,
    dateWindow,
    explicitReferences,
    matchedModules,
    assignments,
    quizzes,
    announcements,
    exclusions,
    uncertainties,
  } = resolution;

  const escYaml = (val: string | null | undefined) => String(val ?? "").replace(/"/g, '\\"');
  const lines = [
    "---",
    "type: canvas-exam-brief",
    `course_id: ${course.id}`,
    `course_code: "${escYaml(course.course_code)}"`,
    `course_name: "${escYaml(course.name)}"`,
    `exam_id: "${escYaml(exam.id)}"`,
    `exam_slug: "${escYaml(exam.slug)}"`,
    `exam_title: "${escYaml(exam.title)}"`,
    `exam_kind: "${escYaml(exam.kind)}"`,
    `due_at: "${escYaml(exam.dueAt)}"`,
    `points_possible: ${exam.pointsPossible ?? "null"}`,
    `is_cumulative: ${Boolean(exam.isCumulative)}`,
    `sync_mode: "${mode}"`,
    `generated_at: "${generatedAt}"`,
    "---",
    "",
    `# Exam Brief: ${exam.title} (${course.course_code || course.name})`,
    "",
    `- **Course:** ${course.course_code ? `${course.course_code} — ` : ""}${course.name}`,
    `- **Exam Date / Due:** ${exam.dueAt || "TBD / Not specified"}`,
    `- **Points Possible:** ${exam.pointsPossible ?? "N/A"}`,
    `- **Cumulative:** ${exam.isCumulative ? "Yes (full-term scope)" : "No"}`,
    `- **Date Window:** ${dateWindow.start ? `(${dateWindow.start}` : "(start of term"} .. ${dateWindow.end ? `${dateWindow.end}]` : "end of term)"}`,
    `- **Detected From:** ${exam.sources.join(", ")}`,
    `- **Sync Mode:** ${mode}`,
  ];

  if (exam.htmlUrl) lines.push(`- **Canvas URL:** ${exam.htmlUrl}`);
  if (exam.description) lines.push("", "## Exam Description", "", exam.description.slice(0, 2000));

  const refBullets: string[] = [];
  if (explicitReferences.modules.length) refBullets.push(`- **Modules:** ${explicitReferences.modules.join(", ")}`);
  if (explicitReferences.lectures.length) refBullets.push(`- **Lectures:** ${explicitReferences.lectures.join(", ")}`);
  if (explicitReferences.chapters.length) refBullets.push(`- **Chapters:** ${explicitReferences.chapters.join(", ")}`);
  if (explicitReferences.weeks.length) refBullets.push(`- **Weeks:** ${explicitReferences.weeks.join(", ")}`);
  if (explicitReferences.excluded.clauses.length) {
    refBullets.push(`- **Excluded Clauses:** ${explicitReferences.excluded.clauses.join(" | ")}`);
  }
  if (refBullets.length > 0) {
    lines.push("", "## Explicit Scope References", "", ...refBullets);
  }

  lines.push("", "## Announcement Excerpts", "");
  if (announcements.length === 0) {
    lines.push("_No exam-scoped announcements found._");
  } else {
    for (const ann of announcements.slice(0, 12)) {
      const posted = ann.posted_at || ann.created_at || "N/A";
      const excerpt = (ann.plainText || htmlToMarkdown(ann.message || ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 450);
      lines.push(`### ${ann.title || "Announcement"} (${posted})`);
      lines.push(`- **Match Reason:** ${ann.reason}`);
      if (excerpt) lines.push(`> ${excerpt}`);
      lines.push("");
    }
  }

  lines.push("", "## Categorized Study Files", "");
  const essentialFiles = fileRecords.filter((f) => f.rank === "essential");
  const helpfulFiles = fileRecords.filter((f) => f.rank === "helpful");

  const renderFileSection = (title: string, emptyText: string, list: ScopedFileRecord[]) => {
    lines.push(`### ${title} (${list.length})`, "");
    if (list.length === 0) {
      lines.push(emptyText);
      return;
    }
    for (const f of list) {
      const relLocal = f.localPath ? path.relative(courseDir, f.localPath) : "(not downloaded)";
      const mdPart = f.companionMarkdownPath
        ? ` | Markdown: \`${path.relative(courseDir, f.companionMarkdownPath)}\``
        : "";
      lines.push(`- \`${relLocal}\`${mdPart} — ${f.reason} (${f.downloadStatus})`);
    }
  };

  renderFileSection("Essential Files", "_No essential files matched._", essentialFiles);
  lines.push("");
  renderFileSection("Helpful Files", "_No additional helpful files matched._", helpfulFiles);

  if (matchedModules.length > 0) {
    lines.push("", `## Matched Modules (${matchedModules.length})`, "");
    for (const m of matchedModules) {
      lines.push(`- **${m.name}** (${m.itemsCount} items, ${m.confidence} confidence) — ${m.reason}`);
    }
  }

  if (studyPages.length > 0) {
    lines.push("", `## Scoped Wiki Pages (${studyPages.length})`, "");
    for (const p of studyPages) {
      const savedPath = pagePaths.get(pageKey(p));
      const pathStr = savedPath ? `\`${path.relative(courseDir, savedPath)}\`` : p.url || "";
      lines.push(`- **${p.title || p.url}** ${pathStr ? `(${pathStr})` : ""} — ${p.reason}`);
    }
  }

  if (assignments.length > 0 || quizzes.length > 0) {
    lines.push("", "## Scoped Assignments & Quizzes", "");
    for (const a of assignments) {
      lines.push(`- **[Assignment]** ${a.name} (Due: ${a.due_at || "N/A"}, Points: ${a.points_possible ?? "N/A"}) — ${a.reason}`);
    }
    for (const q of quizzes) {
      lines.push(`- **[Quiz]** ${q.title} (Due: ${q.due_at || "N/A"}, Points: ${q.points_possible ?? "N/A"}) — ${q.reason}`);
    }
  }

  const quarantinedNames = [
    ...quarantinedFiles.map((f) => f.name),
    ...quarantinedPages.map((p) => `${p.title || p.url} (wiki page)`),
    ...params.sweptAnswerKeys.map((name) => `${name} (moved out of study folders from an earlier sync)`),
  ];
  if (quarantinedNames.length > 0) {
    lines.push(
      "",
      `## Withheld Answer Keys (${quarantinedNames.length})`,
      "",
      "_These look like solutions or answer keys, so they are kept out of study materials and are not readable by tutoring agents. Names only, so the owner can spot false positives._",
      "",
    );
    for (const name of quarantinedNames) lines.push(`- ${name}`);
  }

  lines.push("", `## Exclusions (${exclusions.length})`, "");
  if (exclusions.length === 0) {
    lines.push("_None._");
  } else {
    for (const ex of exclusions.slice(0, 40)) {
      lines.push(`- **[${ex.type}]** ${ex.name} — ${ex.reason}`);
    }
    if (exclusions.length > 40) {
      lines.push(`- _...and ${exclusions.length - 40} more excluded items (see \`exam-manifest.json\`)._`);
    }
  }

  lines.push("", `## Uncertainties & Coverage Notes (${uncertainties.length})`, "");
  if (uncertainties.length === 0) {
    lines.push("_No structural uncertainties flagged._");
  } else {
    for (const u of uncertainties) {
      lines.push(`- ${u}`);
    }
  }
  lines.push("");

  return lines.join("\n");
}

export async function listCoursesWithLocalMeta(
  client: CanvasClient | null,
  options: { archiveDir: string; includeCompleted?: boolean; signal?: AbortSignal },
): Promise<{ courses: CourseSummary[]; offlineUsed: boolean }> {
  const snapshots = findLocalCourseSnapshots(options.archiveDir);
  const snapById = new Map(snapshots.map((s) => [s.course.id, s]));

  if (client) {
    try {
      const liveCourses = await client.listCourses<CanvasCourse>({
        includeCompleted: options.includeCompleted ?? false,
        signal: options.signal,
      });
      return {
        courses: liveCourses.map((c) => toCourseSummary(c, snapById.get(c.id) ?? null)),
        offlineUsed: false,
      };
    } catch (err) {
      if (snapshots.length === 0) throw err;
    }
  }

  if (snapshots.length === 0) {
    throw new CanvasAuthExpiredError("Canvas authentication is not configured and no local archive exists.");
  }

  return {
    courses: snapshots.map((s) => toCourseSummary(s.course, s)),
    offlineUsed: true,
  };
}

export interface InspectCourseResult {
  course: CourseSummary;
  exams: ExamSummary[];
  modules: Array<{ id: number; name: string; itemsCount: number; unlockAt: string | null }>;
  announcements: Array<{ id: number; title: string; postedAt: string | null }>;
  offlineUsed: boolean;
}

export async function inspectCourse(
  client: CanvasClient | null,
  options: {
    course: string | number;
    archiveDir: string;
    includeCompleted?: boolean;
    offline?: boolean;
    signal?: AbortSignal;
  },
): Promise<InspectCourseResult> {
  const snapshots = findLocalCourseSnapshots(options.archiveDir);
  const findLocalMatch = (query: string | number): LocalCourseSnapshot | null => {
    const matched = matchCourseFromList(
      snapshots.map((s) => s.course),
      query,
    );
    return matched ? snapshots.find((s) => s.course.id === matched.id) ?? null : null;
  };

  let targetCourse: CanvasCourse | null = null;
  let courseDir: string | null = null;
  let bundle: CourseBundle | null = null;
  let offlineUsed = Boolean(options.offline);

  if (client && !options.offline) {
    try {
      const courses = await client.listCourses<CanvasCourse>({
        includeCompleted: options.includeCompleted ?? true,
        signal: options.signal,
      });
      targetCourse = matchCourseFromList(courses, options.course);
      if (!targetCourse) {
        throw new Error(`Course matching "${options.course}" not found.`);
      }
      const localSnap = snapshots.find((s) => s.course.id === targetCourse!.id) ?? null;
      courseDir = localSnap?.courseDir ?? null;

      const [modulesRes, assignmentsRes, announcementsRes, quizzesRes, calRes] = await Promise.all([
        client.safeGetPaginated<CanvasModule>(`courses/${targetCourse.id}/modules`, { include: ["items", "content_details"] }, options.signal),
        client.safeGetPaginated<CanvasAssignment>(`courses/${targetCourse.id}/assignments`, {}, options.signal),
        client.safeGetPaginated<CanvasAnnouncement>(`courses/${targetCourse.id}/discussion_topics`, { only_announcements: true }, options.signal),
        client.safeGetPaginated<CanvasQuiz>(`courses/${targetCourse.id}/quizzes`, {}, options.signal),
        client.safeGetPaginated<CanvasCalendarEvent>("calendar_events", { context_codes: [`course_${targetCourse.id}`], all_events: true }, options.signal),
      ]);

      const authErr = [modulesRes, assignmentsRes, announcementsRes, quizzesRes, calRes].find(
        (r) => r.authExpired,
      );
      if (authErr) throw new CanvasAuthExpiredError(authErr.error);

      bundle = {
        course: targetCourse,
        modules: modulesRes.data,
        assignments: assignmentsRes.data,
        announcements: announcementsRes.data,
        quizzes: quizzesRes.data,
        calendarEvents: calRes.data,
      };
    } catch (err) {
      const fallback = findLocalMatch(options.course);
      if (!fallback) throw err;
      offlineUsed = true;
      targetCourse = fallback.course;
      courseDir = fallback.courseDir;
      bundle = loadLocalCourseBundle(fallback.courseDir);
    }
  } else {
    const snap = findLocalMatch(options.course);
    if (!snap) {
      if (!client && !options.offline) {
        throw new CanvasAuthExpiredError("Canvas authentication is not configured and no local snapshot exists.");
      }
      throw new Error(`No local _raw/ snapshot matching course "${options.course}" found.`);
    }
    offlineUsed = true;
    targetCourse = snap.course;
    courseDir = snap.courseDir;
    bundle = loadLocalCourseBundle(snap.courseDir);
  }

  const detectedExams = detectCourseExams(bundle);
  const localSnap = snapshots.find((s) => s.course.id === targetCourse!.id) ?? null;

  return {
    course: toCourseSummary(targetCourse, localSnap),
    exams: detectedExams.map((e) => toExamSummary(e, courseDir)),
    modules: (bundle.modules ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      itemsCount: Array.isArray(m.items) ? m.items.length : 0,
      unlockAt: m.unlock_at ?? null,
    })),
    announcements: (bundle.announcements ?? []).map((a) => ({
      id: a.id,
      title: a.title || "Announcement",
      postedAt: a.posted_at || a.created_at || null,
    })),
    offlineUsed,
  };
}

export interface SyncExamBundleOptions {
  course: string | number;
  examQuery: string;
  archiveDir: string;
  maxFileSizeMb?: number;
  offline?: boolean;
  downloadFiles?: boolean;
  skipExistingFiles?: boolean;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
}

export async function syncExamBundle(
  client: CanvasClient | null,
  options: SyncExamBundleOptions,
): Promise<SyncExamResult> {
  const {
    course,
    examQuery,
    archiveDir,
    maxFileSizeMb = 250,
    offline = false,
    downloadFiles = true,
    skipExistingFiles = true,
    onProgress,
    signal,
  } = options;

  if (!examQuery.trim()) throw new Error("An exam query is required.");

  const destRoot = path.resolve(expandHome(archiveDir));
  const maxFileSizeBytes = maxFileSizeMb > 0 ? maxFileSizeMb * 1024 * 1024 : null;
  const log = (msg: string) => onProgress?.(msg);

  const snapshots = findLocalCourseSnapshots(destRoot);
  const findLocalMatch = (query: string | number): LocalCourseSnapshot | null => {
    const matched = matchCourseFromList(
      snapshots.map((s) => s.course),
      query,
    );
    return matched ? snapshots.find((s) => s.course.id === matched.id) ?? null : null;
  };

  let activeClient = offline ? null : client;
  let offlineUsed = Boolean(offline || !activeClient);
  let targetCourse: CanvasCourse | null = null;
  let courseDir = "";
  let rawDir = "";
  let courseBundle: CourseBundle | null = null;
  const extraUncertainties: string[] = [];

  if (activeClient && !offline) {
    try {
      const courses = await activeClient.listCourses<CanvasCourse>({ includeCompleted: true, signal });
      targetCourse = matchCourseFromList(courses, course);
      if (!targetCourse) {
        const available = courses.map((c) => `${c.course_code || c.name} (id: ${c.id})`).join(", ");
        throw new Error(`Course matching "${course}" not found. Available courses: ${available || "none"}`);
      }

      const existing = snapshots.find((s) => s.course.id === targetCourse!.id);
      courseDir = existing?.courseDir ?? path.join(destRoot, "Courses", formatCourseFolderName(targetCourse));
      rawDir = path.join(courseDir, "_raw");
      log(`[${targetCourse.course_code || targetCourse.id}] Fetching course metadata and inline references...`);

      const live = await fetchLiveCourseBundle(activeClient, targetCourse, rawDir, signal);
      courseBundle = live.bundle;
      if (live.unresolvedFileIds.length > 0) {
        extraUncertainties.push(
          `Could not resolve ${live.unresolvedFileIds.length} inline file ID(s) via Canvas API: ${live.unresolvedFileIds.join(", ")}`,
        );
      }
      offlineUsed = false;
    } catch (err) {
      const fallback = findLocalMatch(course);
      if (!fallback) throw err;
      activeClient = null;
      offlineUsed = true;
      targetCourse = fallback.course;
      courseDir = fallback.courseDir;
      rawDir = fallback.rawDir;
      courseBundle = loadLocalCourseBundle(courseDir);
      extraUncertainties.push(
        err instanceof CanvasAuthExpiredError
          ? "Canvas sign-in is missing or expired; used cached _raw/ snapshot."
          : "Live Canvas refresh failed; used cached _raw/ snapshot.",
      );
    }
  } else {
    const snap = findLocalMatch(course);
    if (!snap) {
      if (!offline && !client) {
        throw new CanvasAuthExpiredError("Canvas authentication is not configured and no local _raw/ snapshot exists.");
      }
      throw new Error(`No local _raw/ snapshot matching course "${course}" found in ${destRoot}.`);
    }
    offlineUsed = true;
    targetCourse = snap.course;
    courseDir = snap.courseDir;
    rawDir = snap.rawDir;
    courseBundle = loadLocalCourseBundle(courseDir);
    if (!offline) {
      extraUncertainties.push("Canvas authentication not configured; resolved exam from local _raw/ snapshot.");
    }
  }

  log(`[${targetCourse.course_code || targetCourse.id}] Resolving scope for "${examQuery}"...`);
  const resolution = resolveExamScope(courseBundle, examQuery);
  if (extraUncertainties.length > 0) {
    resolution.uncertainties.unshift(...extraUncertainties);
  }

  const folderMap = buildFolderMap(courseBundle.folders);
  const examDir = path.join(courseDir, "_exams", resolution.exam.slug);
  const quarantineDir = path.join(examDir, ANSWER_KEY_DIR_NAME);
  const pagesDir = path.join(courseDir, "Pages");
  const pagePaths = new Map<string, string>();
  const answerKeyPageIds = new Set<string>();
  for (const p of resolution.pages) {
    const isKey = answerKeyMatch({ title: p.title || p.url }) !== null;
    if (isKey) {
      answerKeyPageIds.add(pageKey(p));
      const stale = path.join(pagesDir, `${sanitizeName(p.title || p.url || "page")}.md`);
      if (fs.existsSync(stale)) fs.rmSync(stale, { force: true });
    }
    if (typeof p.body === "string") {
      const outPath = writePageMarkdown(isKey ? path.join(quarantineDir, "Pages") : pagesDir, p);
      if (outPath) pagePaths.set(pageKey(p), outPath);
    }
  }

  /** Study files live under Files/; answer keys under the exam's quarantine folder. */
  const localPathFor = (fileObj: (typeof resolution.files)[number]) => {
    const folderRel =
      fileObj.folderPath !== undefined
        ? fileObj.folderPath
        : (fileObj.folder_id ? folderMap.get(fileObj.folder_id) : undefined) ?? "";
    const sanitizedFolder = folderRel
      ? folderRel
          .split("/")
          .filter(Boolean)
          .map((seg) => sanitizeName(seg))
          .join("/")
      : "";
    const fileName = sanitizeName(fileObj.display_name || fileObj.filename || `file-${fileObj.id}`);
    const answerKey = answerKeyMatch({ ...fileObj, folderPath: folderRel }) !== null;
    const studyPath = path.join(courseDir, "Files", sanitizedFolder, fileName);
    const destPath = answerKey ? path.join(quarantineDir, "Files", sanitizedFolder, fileName) : studyPath;
    const coursePath = path.join(courseDir, ANSWER_KEY_DIR_NAME, "Files", sanitizedFolder, fileName);
    return { sanitizedFolder, fileName, answerKey, studyPath, coursePath, destPath };
  };

  const fileResults = new Map<number, { status: string; destPath: string }>();
  let filesDownloaded = 0;
  let filesSkipped = 0;

  if (downloadFiles && !offlineUsed && activeClient && resolution.files.length > 0) {
    log(`[${targetCourse.course_code || targetCourse.id}] Syncing ${resolution.files.length} scoped exam files...`);
    const cache = readFileSyncCache(rawDir);
    let completed = 0;

    await runConcurrent(resolution.files, 6, async (fileObj) => {
      signal?.throwIfAborted();
      const { answerKey, studyPath, coursePath, destPath } = localPathFor(fileObj);
      if (answerKey) moveIntoQuarantine([studyPath, coursePath], destPath);
      const cacheKey = path.relative(courseDir, destPath);
      const cachedEntry = cache[cacheKey];
      const downloadUrl =
        fileObj.url || `${activeClient.baseUrl}/files/${fileObj.id}/download?download_frd=1`;

      try {
        const dl = await activeClient.downloadFile(downloadUrl, destPath, {
          skipExisting: skipExistingFiles,
          expectedSize: fileObj.size ?? null,
          expectedUpdatedAt: fileObj.updated_at ?? null,
          cachedUpdatedAt: cachedEntry?.updated_at ?? null,
          maxFileSizeBytes,
          signal,
        });
        fileResults.set(fileObj.id, { status: dl.status, destPath });
        if (dl.status === "downloaded") {
          filesDownloaded += 1;
          cache[cacheKey] = {
            id: fileObj.id,
            size: fileObj.size ?? dl.size ?? null,
            updated_at: fileObj.updated_at ?? null,
          };
        } else if (dl.status === "skipped_existing" || dl.status === "skipped_size_limit") {
          filesSkipped += 1;
        }
      } catch (err) {
        if (err instanceof CanvasAuthExpiredError) throw err;
        fileResults.set(fileObj.id, { status: "failed", destPath });
      }

      completed += 1;
      if (completed % 5 === 0 || completed === resolution.files.length) {
        log(`[${targetCourse!.course_code || targetCourse!.id}] Files synced: ${completed}/${resolution.files.length}`);
      }
    });

    writeFileSyncCache(rawDir, cache);
  }

  let filesConverted = 0;
  const fileRecords: ScopedFileRecord[] = resolution.files.map((fileObj) => {
    const { sanitizedFolder, fileName, answerKey, studyPath, coursePath, destPath: expectedLocalPath } = localPathFor(fileObj);
    if (answerKey) moveIntoQuarantine([studyPath, coursePath], expectedLocalPath);
    const dlInfo = fileResults.get(fileObj.id);
    const existsOnDisk = fs.existsSync(expectedLocalPath);
    const localPath =
      dlInfo?.destPath && fs.existsSync(dlInfo.destPath)
        ? dlInfo.destPath
        : existsOnDisk
        ? expectedLocalPath
        : null;

    const downloadStatus =
      dlInfo?.status ??
      (existsOnDisk ? "existing_local" : downloadFiles && !offlineUsed ? "not_downloaded" : "metadata_only");

    if (!dlInfo && !existsOnDisk) {
      filesSkipped += 1;
    }

    let companionMarkdownPath: string | null = null;
    if (localPath) {
      try {
        const mdPath = generateCompanionMarkdown(localPath);
        if (mdPath) {
          companionMarkdownPath = mdPath;
          filesConverted += 1;
        }
      } catch {
        // Ignore individual converter errors so partial bundles still succeed.
      }
    }

    return {
      id: fileObj.id,
      name: fileObj.display_name || fileObj.filename || fileName,
      rank: fileObj.rank,
      reason: fileObj.reason,
      size: fileObj.size ?? null,
      updatedAt: fileObj.updated_at ?? null,
      folderPath: sanitizedFolder,
      localPath,
      companionMarkdownPath,
      downloadStatus,
      answerKey,
    };
  });
  const answerKeysQuarantined = fileRecords.filter((f) => f.answerKey).length + answerKeyPageIds.size;
  const sweptAnswerKeys = sweepCourseAnswerKeys(courseDir);

  const generatedAt = new Date().toISOString();
  const mode = offlineUsed ? (offline ? "offline" : "offline-fallback") : "live";
  fs.mkdirSync(examDir, { recursive: true });
  const manifestPath = path.join(examDir, "exam-manifest.json");
  const briefPath = path.join(examDir, "EXAM_BRIEF.md");

  const manifest = {
    schemaVersion: 1,
    generatedAt,
    mode,
    course: {
      id: targetCourse.id,
      courseCode: targetCourse.course_code ?? null,
      name: targetCourse.name,
      term: targetCourse.term?.name ?? null,
      courseDir,
    },
    exam: {
      id: resolution.exam.id,
      slug: resolution.exam.slug,
      title: resolution.exam.title,
      kind: resolution.exam.kind,
      dueAt: resolution.exam.dueAt,
      pointsPossible: resolution.exam.pointsPossible,
      isCumulative: resolution.exam.isCumulative,
      windowStart: resolution.exam.windowStart,
      windowEnd: resolution.exam.windowEnd,
      sources: resolution.exam.sources,
      htmlUrl: resolution.exam.htmlUrl,
    },
    explicitReferences: resolution.explicitReferences,
    matchedModules: resolution.matchedModules,
    assignments: resolution.assignments.map((a) => ({
      id: a.id,
      name: a.name,
      dueAt: a.due_at ?? null,
      pointsPossible: a.points_possible ?? null,
      reason: a.reason,
    })),
    quizzes: resolution.quizzes.map((q) => ({
      id: q.id,
      title: q.title,
      dueAt: q.due_at ?? null,
      pointsPossible: q.points_possible ?? null,
      reason: q.reason,
    })),
    announcements: resolution.announcements.map((ann) => ({
      id: ann.id,
      title: ann.title ?? "Announcement",
      postedAt: ann.posted_at || ann.created_at || null,
      reason: ann.reason,
      excerpt: (ann.plainText || htmlToMarkdown(ann.message || "")).slice(0, 500),
    })),
    pages: resolution.pages.map((p) => ({
      url: p.url || null,
      title: p.title || p.url || null,
      updatedAt: p.updated_at ?? null,
      localPath: pagePaths.get(pageKey(p)) ?? null,
      reason: p.reason,
      answerKey: answerKeyPageIds.has(pageKey(p)),
    })),
    files: fileRecords,
    exclusions: resolution.exclusions,
    uncertainties: resolution.uncertainties,
    stats: {
      matchedModules: resolution.matchedModules.length,
      assignments: resolution.assignments.length,
      quizzes: resolution.quizzes.length,
      announcements: resolution.announcements.length,
      pages: resolution.pages.length,
      totalFilesInScope: fileRecords.length,
      filesDownloaded,
      filesSkipped,
      filesConverted,
      answerKeysQuarantined,
      answerKeysSweptFromStudyFolders: sweptAnswerKeys.length,
      exclusions: resolution.exclusions.length,
      uncertainties: resolution.uncertainties.length,
    },
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  const briefMd = formatExamBriefMarkdown({
    course: targetCourse,
    courseDir,
    resolution,
    fileRecords,
    pagePaths,
    answerKeyPageIds,
    sweptAnswerKeys,
    mode,
    generatedAt,
  });
  fs.writeFileSync(briefPath, briefMd, "utf8");

  return {
    course: {
      id: targetCourse.id,
      code: targetCourse.course_code || "",
      name: targetCourse.name,
      term: targetCourse.term?.name ?? null,
      dir: courseDir,
    },
    exam: {
      ...toExamSummary(resolution.exam, courseDir),
      syncedAt: generatedAt,
      briefPath,
    },
    briefPath,
    manifestPath,
    matchedModules: resolution.matchedModules.map((m) => ({
      id: m.id,
      name: m.name,
      reason: m.reason,
      confidence: m.confidence,
    })),
    filesDownloaded,
    filesSkipped,
    filesConverted,
    answerKeysQuarantined,
    filePaths: fileRecords.filter((f) => !f.answerKey).map((f) => ({
      path: f.localPath ?? path.join(courseDir, "Files", f.folderPath, sanitizeName(f.name)),
      ...(f.companionMarkdownPath ? { convertedPath: f.companionMarkdownPath } : {}),
      tier: f.rank,
      reason: f.reason,
    })),
    exclusions: resolution.exclusions.map((ex) => `[${ex.type}] ${ex.name} — ${ex.reason}`),
    uncertainties: resolution.uncertainties,
    offlineUsed,
  };
}

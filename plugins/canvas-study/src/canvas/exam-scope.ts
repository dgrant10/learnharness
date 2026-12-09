import { extractCanvasReferences, stripHtmlTags } from "./html-links.ts";

export interface CanvasEnrollment {
  type?: string;
  role?: string;
  computed_current_score?: number | null;
  computed_current_grade?: string | null;
  computed_final_score?: number | null;
  computed_final_grade?: string | null;
}

export interface CanvasCourse {
  id: number;
  name: string;
  course_code?: string;
  term?: { name?: string | null; start_at?: string | null } | null;
  start_at?: string | null;
  created_at?: string | null;
  syllabus_body?: string | null;
  teachers?: Array<{ display_name?: string }>;
  enrollments?: CanvasEnrollment[];
  access_restricted_by_date?: boolean;
}

export interface CanvasModuleItem {
  id?: number;
  title?: string;
  type?: string;
  content_id?: number;
  page_url?: string;
  html_url?: string;
  external_url?: string;
  indent?: number;
  content_details?: {
    due_at?: string | null;
    points_possible?: number | null;
  };
}

export interface CanvasModule {
  id: number;
  name: string;
  position?: number;
  unlock_at?: string | null;
  items?: CanvasModuleItem[];
}

export interface CanvasAssignment {
  id: number;
  name: string;
  due_at?: string | null;
  points_possible?: number | null;
  description?: string | null;
  html_url?: string | null;
  quiz_id?: number | null;
  submission_types?: string[];
  external_tool_tag_attributes?: { url?: string };
  submission?: {
    score?: number | null;
    grade?: string | null;
    workflow_state?: string;
    missing?: boolean;
    body?: string | null;
    attachments?: Array<{
      id?: number;
      filename?: string;
      display_name?: string;
      url?: string;
      size?: number;
    }>;
  };
}

export interface CanvasQuiz {
  id: number;
  title: string;
  due_at?: string | null;
  points_possible?: number | null;
  description?: string | null;
  html_url?: string | null;
  assignment_id?: number | null;
  question_count?: number | null;
  time_limit?: number | null;
}

export interface CanvasAnnouncement {
  id: number;
  title?: string;
  message?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  author?: { display_name?: string };
}

export interface CanvasPage {
  page_id?: number;
  url: string;
  title?: string;
  body?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface CanvasFile {
  id: number;
  display_name?: string;
  filename?: string;
  folder_id?: number;
  size?: number | null;
  updated_at?: string | null;
  created_at?: string | null;
  url?: string;
}

export interface CanvasFolder {
  id: number;
  name?: string;
  full_name?: string;
}

export interface CanvasCalendarEvent {
  id: number;
  title?: string;
  start_at?: string | null;
  end_at?: string | null;
  all_day_date?: string | null;
  description?: string | null;
  html_url?: string | null;
  assignment?: { id?: number; points_possible?: number | null } | null;
}

export interface CourseBundle {
  course?: Partial<CanvasCourse>;
  modules?: CanvasModule[];
  assignments?: CanvasAssignment[];
  quizzes?: CanvasQuiz[];
  announcements?: CanvasAnnouncement[];
  pages?: CanvasPage[];
  files?: CanvasFile[];
  folders?: CanvasFolder[];
  calendarEvents?: CanvasCalendarEvent[];
}

export type ExamSourceName = "assignment" | "quiz" | "calendar_event" | "module" | "syllabus";

export interface DetectedExam {
  id: string;
  slug: string;
  canonicalKey: string;
  title: string;
  kind: "final" | "midterm" | "test" | "exam";
  dueAt: string | null;
  pointsPossible: number | null;
  isCumulative: boolean;
  windowStart: string | null;
  windowEnd: string | null;
  sources: ExamSourceName[];
  assignmentId: number | null;
  quizId: number | null;
  calendarEventId: number | null;
  description: string;
  descriptionHtml: string;
  syllabusLines: string[];
  htmlUrl: string | null;
}

export interface ExplicitScopeReferences {
  modules: number[];
  lectures: number[];
  chapters: number[];
  weeks: number[];
  excluded: {
    modules: number[];
    lectures: number[];
    chapters: number[];
    weeks: number[];
    clauses: string[];
  };
}

export interface MatchedModule {
  id: number;
  name: string;
  position: number;
  unlock_at: string | null;
  itemsCount: number;
  reason: string;
  confidence: "high" | "medium";
}

export interface ScopedAssignment extends CanvasAssignment {
  reason: string;
}

export interface ScopedQuiz extends CanvasQuiz {
  reason: string;
}

export interface ScopedAnnouncement extends CanvasAnnouncement {
  plainText: string;
  reason: string;
}

export interface ScopedPage extends CanvasPage {
  reason: string;
}

export interface ScopedFile extends CanvasFile {
  folderPath: string;
  rank: "essential" | "helpful";
  reason: string;
}

export interface ScopeExclusion {
  type: "announcement" | "module" | "assignment" | "quiz" | "page" | "file";
  id: number | string | null;
  name: string;
  reason: string;
}

export interface ExamScopeResolution {
  exam: DetectedExam;
  allDetectedExams: DetectedExam[];
  dateWindow: {
    start: string | null;
    end: string | null;
    isCumulative: boolean;
  };
  explicitReferences: ExplicitScopeReferences;
  matchedModules: MatchedModule[];
  pages: ScopedPage[];
  files: ScopedFile[];
  assignments: ScopedAssignment[];
  quizzes: ScopedQuiz[];
  announcements: ScopedAnnouncement[];
  exclusions: ScopeExclusion[];
  uncertainties: string[];
}

export function slugify(str: string | null | undefined, fallback = "exam"): string {
  const cleaned = String(str || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned || fallback).slice(0, 80);
}

const NON_EXAM_PREP_RE =
  /\b(practice|sample|mock|review|study\s*guide|prep|preparation|solutions?|answer\s*key|rubric|reflection|survey|evaluation|corrections?|regrade|syllabus\s*quiz|check[- ]?in|cheat\s*sheet|formula\s*sheet|info(?:rmation)?\s*sheet)\b/i;

const NON_EXAM_FINAL_DELIVERABLE_RE =
  /\bfinal\s+(paper|project|draft|presentation|report|essay|reflection|portfolio|submission|video|demo|deliverable)\b/i;

const EXAM_TITLE_RE =
  /\b(midterm(?:\s*(?:\d+|[ivx]+|exam))?|final\s*exam|final\s*test|exam\s*(?:\d+|[ivx]+|[a-d]\b)?|prelim(?:\s*(?:\d+|[ivx]+))?|test\s*(?:\d+|[ivx]+))\b/i;

const ROMAN_MAP: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const EXCLUSION_CLAUSE_RE =
  /(?:does\s+not\s+cover|doesn['’]t\s+cover|will\s+not\s+cover|won['’]t\s+cover|not\s+cover(?:ed|ing)?|not\s+on\s+(?:the\s+)?(?:exam|midterm|final|test)|exclud(?:e|es|ed|ing)|omitt?(?:ed|ing)?|skip(?:ped|ping)?|except(?:\s+for)?)[^.;\n]*/gi;

const STUDY_GUIDE_RE =
  /\b(review|practice|sample|mock|formula|equations?|cheat\s*sheet|solutions?|answer\s*key|key|study\s*guide|recap|prep)\b/i;

function isExamCandidateTitle(title: string | null | undefined, options: { allowBareFinal?: boolean } = {}): boolean {
  const text = String(title || "").trim();
  if (!text) return false;
  if (NON_EXAM_PREP_RE.test(text)) return false;
  if (NON_EXAM_FINAL_DELIVERABLE_RE.test(text) && !/\b(exam|test)\b/i.test(text)) {
    return false;
  }
  if (EXAM_TITLE_RE.test(text)) return true;
  if (options.allowBareFinal && /^\s*finals?\s*$/i.test(text)) return true;
  return false;
}

export function canonicalExamKey(title: string | null | undefined): string {
  const lower = String(title || "").toLowerCase();
  if (/\bfinal\b/.test(lower)) return "final";

  const numMatch = lower.match(/\b(?:exam|midterm|test|prelim)\s*(?:#|no\.?\s*)?(\d+|[ivx]+)\b/);
  if (numMatch?.[1]) {
    const rawNum = numMatch[1];
    const num = /^\d+$/.test(rawNum) ? rawNum : String(ROMAN_MAP[rawNum] ?? rawNum);
    if (/\bmidterm\b/.test(lower)) return `midterm:${num}`;
    if (/\btest\b/.test(lower)) return `test:${num}`;
    if (/\bprelim\b/.test(lower)) return `prelim:${num}`;
    return `exam:${num}`;
  }

  if (/\bmidterm\b/.test(lower)) return "midterm";
  if (/\bexam\b/.test(lower)) return "exam";
  return slugify(lower);
}

function inferExamKind(title: string): DetectedExam["kind"] {
  const lower = title.toLowerCase();
  if (/\bfinal\b/.test(lower)) return "final";
  if (/\bmidterm\b/.test(lower)) return "midterm";
  if (/\btest\b/.test(lower)) return "test";
  return "exam";
}

function inferCourseYear(courseBundle: CourseBundle): number {
  const candidates: Array<string | null | undefined> = [
    courseBundle.course?.term?.start_at,
    courseBundle.course?.start_at,
    courseBundle.course?.created_at,
    ...(Array.isArray(courseBundle.assignments) ? courseBundle.assignments.map((a) => a.due_at) : []),
    ...(Array.isArray(courseBundle.quizzes) ? courseBundle.quizzes.map((q) => q.due_at) : []),
  ];
  for (const dt of candidates) {
    if (!dt) continue;
    const d = new Date(dt);
    if (!Number.isNaN(d.getTime())) return d.getUTCFullYear();
  }
  return new Date().getUTCFullYear();
}

function parseDateFromText(line: string, fallbackYear: number): string | null {
  const text = String(line || "");
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso?.[1] && iso[2] && iso[3]) {
    return `${iso[1]}-${iso[2]}-${iso[3]}T23:59:00Z`;
  }

  const monRe =
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?\b/i;
  const monMatch = text.match(monRe);
  if (monMatch?.[1] && monMatch[2]) {
    const month = MONTH_INDEX[monMatch[1].toLowerCase()];
    const day = Number(monMatch[2]);
    const year = monMatch[3] ? Number(monMatch[3]) : fallbackYear;
    if (month !== undefined && day >= 1 && day <= 31) {
      const mm = String(month + 1).padStart(2, "0");
      const dd = String(day).padStart(2, "0");
      return `${year}-${mm}-${dd}T23:59:00Z`;
    }
  }

  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash?.[1] && slash[2]) {
    const mNum = Number(slash[1]);
    const dNum = Number(slash[2]);
    let year = fallbackYear;
    if (slash[3]) {
      year = slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3]);
    }
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${year}-${String(mNum).padStart(2, "0")}-${String(dNum).padStart(2, "0")}T23:59:00Z`;
    }
  }
  return null;
}

interface RawExamCandidate {
  source: ExamSourceName;
  assignmentId: number | null;
  quizId: number | null;
  calendarEventId: number | null;
  title: string;
  dueAt: string | null;
  pointsPossible: number | null;
  description: string;
  htmlUrl: string | null;
  syllabusLine: string | null;
}

function extractSyllabusExamCandidates(
  syllabusHtml: string | null | undefined,
  fallbackYear: number,
): RawExamCandidate[] {
  if (!syllabusHtml) return [];
  const plain = stripHtmlTags(syllabusHtml);
  const lines = plain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const candidates: RawExamCandidate[] = [];
  for (const line of lines) {
    const hasDate = Boolean(parseDateFromText(line, fallbackYear));
    const looksStructured = /^[-*#|\d]/.test(line) || /[:–—|\-]/.test(line);
    if (!hasDate && !looksStructured) continue;

    const examMatch = line.match(EXAM_TITLE_RE);
    if (!examMatch?.[0]) continue;
    if (
      /\b(policy|makeup|make-up|missed|grading\s+scale|weights?|dropped|worth\s+\d+%)\b/i.test(line) &&
      !hasDate
    ) {
      continue;
    }

    const rawLabel = examMatch[0].trim();
    if (!isExamCandidateTitle(rawLabel, { allowBareFinal: true })) continue;
    const leadClause = (line.split(/[|:\-–—]/)[0] ?? "").trim();
    if (NON_EXAM_PREP_RE.test(leadClause) && leadClause.toLowerCase().includes(rawLabel.toLowerCase())) {
      continue;
    }

    const dueAt = parseDateFromText(line, fallbackYear);
    candidates.push({
      source: "syllabus",
      assignmentId: null,
      quizId: null,
      calendarEventId: null,
      title: rawLabel.replace(/\s+/g, " "),
      dueAt,
      pointsPossible: null,
      description: line,
      syllabusLine: line,
      htmlUrl: null,
    });
  }
  return candidates;
}

function datesAreClose(aIso: string | null, bIso: string | null, maxDays = 6): boolean {
  if (!aIso || !bIso) return false;
  const ta = Date.parse(aIso);
  const tb = Date.parse(bIso);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return false;
  return Math.abs(ta - tb) <= maxDays * 24 * 60 * 60 * 1000;
}

/**
 * Identifies candidate exams/midterms/finals/tests across assignments, quizzes,
 * calendar events, syllabus lines, and module titles, deduplicates across sources,
 * and sorts chronologically to compute `(previousExam.dueAt, targetExam.dueAt]` windows.
 */
export function detectCourseExams(courseBundle: CourseBundle = {}): DetectedExam[] {
  const course = courseBundle.course ?? {};
  const assignments = Array.isArray(courseBundle.assignments) ? courseBundle.assignments : [];
  const quizzes = Array.isArray(courseBundle.quizzes) ? courseBundle.quizzes : [];
  const calendarEvents = Array.isArray(courseBundle.calendarEvents) ? courseBundle.calendarEvents : [];
  const modules = Array.isArray(courseBundle.modules) ? courseBundle.modules : [];
  const fallbackYear = inferCourseYear(courseBundle);

  const rawCandidates: RawExamCandidate[] = [];

  for (const a of assignments) {
    if (!a || !isExamCandidateTitle(a.name)) continue;
    rawCandidates.push({
      source: "assignment",
      assignmentId: a.id ?? null,
      quizId: a.quiz_id ?? null,
      calendarEventId: null,
      title: a.name.trim(),
      dueAt: a.due_at ?? null,
      pointsPossible: a.points_possible ?? null,
      description: a.description ?? "",
      htmlUrl: a.html_url ?? null,
      syllabusLine: null,
    });
  }

  for (const q of quizzes) {
    if (!q || !isExamCandidateTitle(q.title, { allowBareFinal: true })) continue;
    rawCandidates.push({
      source: "quiz",
      assignmentId: q.assignment_id ?? null,
      quizId: q.id ?? null,
      calendarEventId: null,
      title: q.title.trim(),
      dueAt: q.due_at ?? null,
      pointsPossible: q.points_possible ?? null,
      description: q.description ?? "",
      htmlUrl: q.html_url ?? null,
      syllabusLine: null,
    });
  }

  for (const ev of calendarEvents) {
    if (!ev || !isExamCandidateTitle(ev.title, { allowBareFinal: true })) continue;
    rawCandidates.push({
      source: "calendar_event",
      assignmentId: ev.assignment?.id ?? null,
      quizId: null,
      calendarEventId: ev.id ?? null,
      title: String(ev.title).trim(),
      dueAt: ev.start_at || ev.end_at || ev.all_day_date || null,
      pointsPossible: ev.assignment?.points_possible ?? null,
      description: ev.description ?? "",
      htmlUrl: ev.html_url ?? null,
      syllabusLine: null,
    });
  }

  for (const s of extractSyllabusExamCandidates(course.syllabus_body, fallbackYear)) {
    rawCandidates.push(s);
  }

  for (const mod of modules) {
    if (!mod || !isExamCandidateTitle(mod.name)) continue;
    rawCandidates.push({
      source: "module",
      assignmentId: null,
      quizId: null,
      calendarEventId: null,
      title: mod.name.trim(),
      dueAt: mod.unlock_at ?? null,
      pointsPossible: null,
      description: "",
      htmlUrl: null,
      syllabusLine: null,
    });
  }

  interface MergedCandidate {
    canonicalKey: string;
    title: string;
    dueAt: string | null;
    pointsPossible: number | null;
    description: string;
    htmlUrl: string | null;
    assignmentId: number | null;
    quizId: number | null;
    calendarEventId: number | null;
    sources: ExamSourceName[];
    syllabusLines: string[];
  }

  const merged: MergedCandidate[] = [];
  for (const cand of rawCandidates) {
    const key = canonicalExamKey(cand.title);
    const existing = merged.find((item) => {
      if (cand.assignmentId && item.assignmentId && String(cand.assignmentId) === String(item.assignmentId)) {
        return true;
      }
      if (cand.quizId && item.quizId && String(cand.quizId) === String(item.quizId)) {
        return true;
      }
      if (item.canonicalKey === key) {
        if (!cand.dueAt || !item.dueAt) return true;
        return datesAreClose(cand.dueAt, item.dueAt, 6);
      }
      return false;
    });

    if (!existing) {
      merged.push({
        canonicalKey: key,
        title: cand.title,
        dueAt: cand.dueAt,
        pointsPossible: cand.pointsPossible,
        description: cand.description,
        htmlUrl: cand.htmlUrl,
        assignmentId: cand.assignmentId,
        quizId: cand.quizId,
        calendarEventId: cand.calendarEventId,
        sources: [cand.source],
        syllabusLines: cand.syllabusLine ? [cand.syllabusLine] : [],
      });
    } else {
      if (!existing.sources.includes(cand.source)) existing.sources.push(cand.source);
      if (!existing.dueAt && cand.dueAt) existing.dueAt = cand.dueAt;
      if (existing.pointsPossible == null && cand.pointsPossible != null) {
        existing.pointsPossible = cand.pointsPossible;
      }
      if (!existing.htmlUrl && cand.htmlUrl) existing.htmlUrl = cand.htmlUrl;
      if (!existing.assignmentId && cand.assignmentId) existing.assignmentId = cand.assignmentId;
      if (!existing.quizId && cand.quizId) existing.quizId = cand.quizId;
      if (!existing.calendarEventId && cand.calendarEventId) existing.calendarEventId = cand.calendarEventId;
      if (cand.source !== "syllabus" && cand.source !== "module" && cand.title.length > existing.title.length) {
        existing.title = cand.title;
      }
      if (cand.description && cand.description.length > existing.description.length) {
        existing.description = cand.description;
      }
      if (cand.syllabusLine && !existing.syllabusLines.includes(cand.syllabusLine)) {
        existing.syllabusLines.push(cand.syllabusLine);
      }
    }
  }

  merged.sort((a, b) => {
    const ta = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
    const tb = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    const aFinal = a.canonicalKey === "final" ? 1 : 0;
    const bFinal = b.canonicalKey === "final" ? 1 : 0;
    if (aFinal !== bFinal) return aFinal - bFinal;
    return a.title.localeCompare(b.title);
  });

  const usedSlugs = new Map<string, number>();
  let lastKnownDueAt: string | null = null;

  return merged.map((item, idx) => {
    const baseSlug = slugify(item.title, `exam-${idx + 1}`);
    const seenCount = usedSlugs.get(baseSlug) ?? 0;
    usedSlugs.set(baseSlug, seenCount + 1);
    const slug = seenCount > 0 ? `${baseSlug}-${seenCount + 1}` : baseSlug;

    const plainDesc = stripHtmlTags(item.description);
    const combinedText = `${item.title} ${plainDesc} ${item.syllabusLines.join(" ")}`;
    const explicitlyNonCumulative = /\b(?:non[- ]?cumulative|not\s+cumulative)\b/i.test(combinedText);
    const isCumulative =
      !explicitlyNonCumulative && /\b(final|cumulative|comprehensive)\b/i.test(combinedText);

    const windowEnd = item.dueAt ?? null;
    const windowStart = isCumulative ? null : lastKnownDueAt;

    if (item.dueAt) {
      lastKnownDueAt = item.dueAt;
    }

    const id = item.assignmentId
      ? `assignment-${item.assignmentId}`
      : item.quizId
      ? `quiz-${item.quizId}`
      : item.calendarEventId
      ? `event-${item.calendarEventId}`
      : item.sources[0] === "module"
      ? `module-${slug}`
      : `syllabus-${slug}`;

    return {
      id,
      slug,
      canonicalKey: item.canonicalKey,
      title: item.title,
      kind: inferExamKind(item.title),
      dueAt: item.dueAt,
      pointsPossible: item.pointsPossible,
      isCumulative,
      windowStart,
      windowEnd,
      sources: item.sources,
      assignmentId: item.assignmentId,
      quizId: item.quizId,
      calendarEventId: item.calendarEventId,
      description: plainDesc,
      descriptionHtml: item.description,
      syllabusLines: item.syllabusLines,
      htmlUrl: item.htmlUrl,
    };
  });
}

function expandNumericTokens(text: string, nounPattern: string): number[] {
  const nums = new Set<number>();
  const rangeRe = new RegExp(
    `\\b(?:${nounPattern})\\s*(\\d{1,3})\\s*(?:-|–|—|\\bto\\b|\\bthrough\\b|\\bthru\\b)\\s*(\\d{1,3})\\b`,
    "gi",
  );
  let match: RegExpExecArray | null;
  while ((match = rangeRe.exec(text)) !== null) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (start > 0 && end >= start && end - start <= 50) {
      for (let n = start; n <= end; n += 1) nums.add(n);
    }
  }

  const listRe = new RegExp(
    `\\b(?:${nounPattern})\\s*(\\d{1,3}(?:\\s*(?:,|and|&)\\s*\\d{1,3})*)`,
    "gi",
  );
  while ((match = listRe.exec(text)) !== null) {
    const digits = (match[1] ?? "").match(/\d{1,3}/g) ?? [];
    for (const d of digits) {
      const val = Number(d);
      if (val > 0 && val <= 200) nums.add(val);
    }
  }

  return Array.from(nums).sort((a, b) => a - b);
}

export function extractExplicitScopeReferences(text: string): ExplicitScopeReferences {
  const raw = String(text || "");
  const excludedParts: string[] = [];
  const positiveText = raw.replace(EXCLUSION_CLAUSE_RE, (clause) => {
    excludedParts.push(clause);
    return " ";
  });
  const excludedText = excludedParts.join("\n");

  const excludeModules = expandNumericTokens(excludedText, "modules?|mods?");
  const excludeLectures = expandNumericTokens(excludedText, "lectures?|lecs?");
  const excludeChapters = expandNumericTokens(excludedText, "chapters?|chs?\\.?");
  const excludeWeeks = expandNumericTokens(excludedText, "weeks?|wks?");

  const modules = expandNumericTokens(positiveText, "modules?|mods?").filter(
    (n) => !excludeModules.includes(n),
  );
  const lectures = expandNumericTokens(positiveText, "lectures?|lecs?").filter(
    (n) => !excludeLectures.includes(n),
  );
  const chapters = expandNumericTokens(positiveText, "chapters?|chs?\\.?").filter(
    (n) => !excludeChapters.includes(n),
  );
  const weeks = expandNumericTokens(positiveText, "weeks?|wks?").filter(
    (n) => !excludeWeeks.includes(n),
  );

  return {
    modules,
    lectures,
    chapters,
    weeks,
    excluded: {
      modules: excludeModules,
      lectures: excludeLectures,
      chapters: excludeChapters,
      weeks: excludeWeeks,
      clauses: excludedParts.map((c) => c.trim()).filter(Boolean),
    },
  };
}

function normalizeForMatching(text: string): string {
  return String(text || "").replace(/_/g, " ");
}

function matchesNumberToken(text: string, nounRegexStr: string, numbers: number[]): boolean {
  if (!text || numbers.length === 0) return false;
  const normalized = normalizeForMatching(text);
  const re = new RegExp(`\\b(?:${nounRegexStr})\\s*0*(\\d{1,3})\\b`, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(normalized)) !== null) {
    if (numbers.includes(Number(match[1]))) return true;
  }
  return false;
}

function matchesExplicitRef(
  text: string,
  refs: Pick<ExplicitScopeReferences, "modules" | "lectures" | "chapters" | "weeks">,
): boolean {
  if (!text) return false;
  return (
    matchesNumberToken(text, "modules?|mods?|m", refs.modules) ||
    matchesNumberToken(text, "lectures?|lecs?|l", refs.lectures) ||
    matchesNumberToken(text, "chapters?|chs?\\.?", refs.chapters) ||
    matchesNumberToken(text, "weeks?|wks?|w", refs.weeks)
  );
}

function isInDateWindow(
  isoDate: string | null | undefined,
  windowStart: string | null,
  windowEnd: string | null,
): boolean | null {
  if (!isoDate) return null;
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return null;
  if (windowStart) {
    const startTs = Date.parse(windowStart);
    if (!Number.isNaN(startTs) && ts <= startTs) return false;
  }
  if (windowEnd) {
    const endTs = Date.parse(windowEnd);
    if (!Number.isNaN(endTs) && ts > endTs) return false;
  }
  return true;
}

function matchesCanonicalMention(lowerText: string, canonicalKey: string): boolean {
  if (canonicalKey === "final") {
    return /\bfinal\s*(?:exam|test|review|study|practice|solutions?|key)\b|\bfinal\b/i.test(lowerText);
  }
  const parts = canonicalKey.split(":");
  if (parts.length === 2 && parts[0] && parts[1]) {
    return new RegExp(`\\b${parts[0]}\\s*(?:#|no\\.?\\s*)?0*${parts[1]}\\b`, "i").test(lowerText);
  }
  return new RegExp(`\\b${canonicalKey}\\b`, "i").test(lowerText);
}

function mentionsOtherExam(
  text: string,
  targetExam: DetectedExam,
  allExams: DetectedExam[],
): string | false {
  const lower = normalizeForMatching(text).toLowerCase();
  if (!lower) return false;

  const targetTitleLower = normalizeForMatching(targetExam.title).toLowerCase();
  const mentionsTarget =
    lower.includes(targetTitleLower) ||
    matchesCanonicalMention(lower, targetExam.canonicalKey);

  if (mentionsTarget) return false;

  for (const other of allExams) {
    if (other.canonicalKey === targetExam.canonicalKey) continue;
    if (matchesCanonicalMention(lower, other.canonicalKey)) {
      return other.title;
    }
  }
  return false;
}

function selectTargetExam(detectedExams: DetectedExam[], examQuery: string): DetectedExam {
  const query = String(examQuery || "").trim();
  if (!query) {
    throw new Error('An exam query is required (e.g. "Exam 2", "Midterm", "Final").');
  }
  if (detectedExams.length === 0) {
    throw new Error("No exams, midterms, or finals were detected in this course.");
  }

  const lower = query.toLowerCase();
  const qKey = canonicalExamKey(query);

  const match =
    detectedExams.find((e) => e.id.toLowerCase() === lower || e.slug === lower) ||
    detectedExams.find((e) => e.title.toLowerCase() === lower) ||
    detectedExams.find((e) => e.canonicalKey === qKey) ||
    detectedExams.find((e) => e.title.toLowerCase().includes(lower)) ||
    detectedExams.find((e) => lower.includes(e.title.toLowerCase())) ||
    (/^\d+$/.test(query) ? detectedExams[Number(query) - 1] : undefined);

  if (!match) {
    const available = detectedExams
      .map((e) => `${e.title}${e.dueAt ? ` (${e.dueAt.slice(0, 10)})` : ""}`)
      .join(", ");
    throw new Error(`No exam matching "${query}" found. Detected exams: ${available}`);
  }
  return match;
}

/**
 * Deterministically resolves the study scope for a target exam in a courseBundle.
 */
export function resolveExamScope(courseBundle: CourseBundle = {}, examQuery: string): ExamScopeResolution {
  const course = courseBundle.course ?? {};
  const courseId = course.id ?? null;
  const modules = Array.isArray(courseBundle.modules) ? courseBundle.modules : [];
  const assignments = Array.isArray(courseBundle.assignments) ? courseBundle.assignments : [];
  const quizzes = Array.isArray(courseBundle.quizzes) ? courseBundle.quizzes : [];
  const announcements = Array.isArray(courseBundle.announcements) ? courseBundle.announcements : [];
  const pages = Array.isArray(courseBundle.pages) ? courseBundle.pages : [];
  const files = Array.isArray(courseBundle.files) ? courseBundle.files : [];
  const folders = Array.isArray(courseBundle.folders) ? courseBundle.folders : [];

  const detectedExams = detectCourseExams(courseBundle);
  const targetExam = selectTargetExam(detectedExams, examQuery);
  const { windowStart, windowEnd, isCumulative } = targetExam;

  const exclusions: ScopeExclusion[] = [];
  const uncertainties: string[] = [];

  if (!windowEnd) {
    uncertainties.push(
      `Target exam "${targetExam.title}" has no due/event date; upper date boundary is unbounded.`,
    );
  }

  const folderPathMap = new Map<number, string>();
  for (const f of folders) {
    if (f?.id) {
      const rel = String(f.full_name || f.name || "").replace(/^course files\/?/i, "");
      folderPathMap.set(f.id, rel);
    }
  }

  const assignmentById = new Map(assignments.filter((a) => Boolean(a?.id)).map((a) => [a.id, a]));
  const quizById = new Map(quizzes.filter((q) => Boolean(q?.id)).map((q) => [q.id, q]));

  // 1. Select relevant announcements first
  const matchedAnnouncements: ScopedAnnouncement[] = [];
  for (const ann of announcements) {
    if (!ann) continue;
    const annText = `${ann.title ?? ""}\n${stripHtmlTags(ann.message)}`;
    const otherExam = mentionsOtherExam(annText, targetExam, detectedExams);
    const postedAt = ann.posted_at || ann.created_at || null;
    const mentionsTarget =
      annText.toLowerCase().includes(targetExam.title.toLowerCase()) ||
      matchesCanonicalMention(annText.toLowerCase(), targetExam.canonicalKey);

    if (otherExam && !mentionsTarget) {
      exclusions.push({
        type: "announcement",
        id: ann.id ?? null,
        name: ann.title || "Announcement",
        reason: `Mentions ${otherExam} rather than ${targetExam.title}`,
      });
      continue;
    }

    const inWin = isInDateWindow(postedAt, windowStart, windowEnd);
    if (mentionsTarget) {
      matchedAnnouncements.push({
        ...ann,
        plainText: stripHtmlTags(ann.message),
        reason: `Explicitly mentions ${targetExam.title}`,
      });
    } else if (
      inWin === true &&
      (isCumulative || STUDY_GUIDE_RE.test(annText) || /\bexam|midterm|final|test|coverage|scope\b/i.test(annText))
    ) {
      matchedAnnouncements.push({
        ...ann,
        plainText: stripHtmlTags(ann.message),
        reason: "Posted during exam window with exam/study keywords",
      });
    } else if (inWin === true) {
      matchedAnnouncements.push({
        ...ann,
        plainText: stripHtmlTags(ann.message),
        reason: "Posted during exam date window",
      });
    } else {
      exclusions.push({
        type: "announcement",
        id: ann.id ?? null,
        name: ann.title || "Announcement",
        reason: inWin === false ? "Posted outside exam date window" : "No date and does not mention target exam",
      });
    }
  }

  // 2. Extract explicit module/lecture/chapter/week references
  const scopeTexts = [
    targetExam.description || "",
    ...targetExam.syllabusLines,
    ...matchedAnnouncements.map((a) => `${a.title ?? ""}\n${a.plainText}`),
  ];
  const explicitReferences = extractExplicitScopeReferences(scopeTexts.join("\n"));
  const hasPositiveExplicitRefs =
    explicitReferences.modules.length > 0 ||
    explicitReferences.lectures.length > 0 ||
    explicitReferences.chapters.length > 0 ||
    explicitReferences.weeks.length > 0;

  if (!hasPositiveExplicitRefs && !isCumulative) {
    uncertainties.push(
      "No explicit Module/Lecture/Chapter range found in exam description, syllabus, or announcements; falling back to chronological date window.",
    );
  }

  // 3. Match Modules
  const matchedModules: MatchedModule[] = [];
  const moduleInferredFileIds = new Set<number>();
  const moduleInferredPageSlugs = new Set<string>();
  let modulesLackingDates = 0;

  for (let i = 0; i < modules.length; i += 1) {
    const mod = modules[i];
    if (!mod) continue;
    const modName = mod.name || `Module ${i + 1}`;
    const items = Array.isArray(mod.items) ? mod.items : [];
    const modPosition = Number(mod.position || i + 1);

    const otherExam = mentionsOtherExam(modName, targetExam, detectedExams);
    if (otherExam && !isCumulative) {
      exclusions.push({
        type: "module",
        id: mod.id ?? null,
        name: modName,
        reason: `Dedicated to ${otherExam}`,
      });
      continue;
    }

    if (matchesExplicitRef(modName, explicitReferences.excluded)) {
      exclusions.push({
        type: "module",
        id: mod.id ?? null,
        name: modName,
        reason: "Explicitly excluded in exam scope notes",
      });
      continue;
    }

    const explicitNameMatch = matchesExplicitRef(modName, explicitReferences);
    const explicitPosMatch =
      explicitReferences.modules.length > 0 &&
      explicitReferences.modules.includes(modPosition) &&
      !/\b(?:module|mod)\s*\d+/i.test(modName);
    const targetReviewMod =
      (modName.toLowerCase().includes(targetExam.title.toLowerCase()) ||
        matchesCanonicalMention(modName.toLowerCase(), targetExam.canonicalKey)) &&
      (STUDY_GUIDE_RE.test(modName) || /\bexam|midterm|final|test\b/i.test(modName));

    const itemDates: string[] = [];
    for (const item of items) {
      const due =
        item.content_details?.due_at ||
        (item.type === "Assignment" && item.content_id ? assignmentById.get(item.content_id)?.due_at : null) ||
        (item.type === "Quiz" && item.content_id ? quizById.get(item.content_id)?.due_at : null);
      if (due) itemDates.push(due);
    }
    if (mod.unlock_at) itemDates.push(mod.unlock_at);

    const anyItemInWindow = itemDates.some((dt) => isInDateWindow(dt, windowStart, windowEnd) === true);
    const allItemsOutsideWindow =
      itemDates.length > 0 && itemDates.every((dt) => isInDateWindow(dt, windowStart, windowEnd) === false);

    if (itemDates.length === 0) modulesLackingDates += 1;

    let includeReason: string | null = null;
    let confidence: "high" | "medium" = "high";

    if (explicitNameMatch || explicitPosMatch) {
      includeReason = "Matched explicit module/lecture/chapter/week reference";
      confidence = "high";
    } else if (targetReviewMod) {
      includeReason = `Dedicated to ${targetExam.title}`;
      confidence = "high";
    } else if (isCumulative) {
      includeReason = "Cumulative exam includes course modules";
      confidence = "medium";
    } else if (hasPositiveExplicitRefs && explicitReferences.modules.length > 0) {
      if (anyItemInWindow && items.some((it) => matchesExplicitRef(it.title ?? "", explicitReferences))) {
        includeReason = "Contains items matching explicit lecture/chapter/week references";
        confidence = "high";
      } else {
        exclusions.push({
          type: "module",
          id: mod.id ?? null,
          name: modName,
          reason: `Outside explicit module scope (${explicitReferences.modules.join(", ")})`,
        });
        continue;
      }
    } else if (anyItemInWindow) {
      includeReason = "Module unlock or item due date falls within exam window";
      confidence = "high";
    } else if (allItemsOutsideWindow) {
      exclusions.push({
        type: "module",
        id: mod.id ?? null,
        name: modName,
        reason: "Module and item dates fall outside exam date window",
      });
      continue;
    } else if (items.some((it) => matchesExplicitRef(it.title ?? "", explicitReferences))) {
      includeReason = "Contains items matching explicit lecture/chapter references";
      confidence = "medium";
    } else {
      exclusions.push({
        type: "module",
        id: mod.id ?? null,
        name: modName,
        reason: "No dates or explicit references linking module to target exam",
      });
      continue;
    }

    matchedModules.push({
      id: mod.id,
      name: modName,
      position: modPosition,
      unlock_at: mod.unlock_at ?? null,
      itemsCount: items.length,
      reason: includeReason,
      confidence,
    });

    for (const item of items) {
      if (item.type === "File" && item.content_id) {
        moduleInferredFileIds.add(Number(item.content_id));
      } else if (item.type === "Page" && item.page_url) {
        moduleInferredPageSlugs.add(item.page_url);
      }
    }
  }

  if (modulesLackingDates > 0 && !hasPositiveExplicitRefs && !isCumulative) {
    uncertainties.push(
      `${modulesLackingDates} module(s) had no unlock_at or item due dates; inclusion relied on explicit keywords only.`,
    );
  }

  // 4. Match Assignments & Quizzes
  const matchedAssignments: ScopedAssignment[] = [];
  const directHtmlSources: string[] = [
    targetExam.descriptionHtml || "",
    ...matchedAnnouncements.map((a) => a.message ?? ""),
    ...(course.syllabus_body ? targetExam.syllabusLines : []),
  ];

  for (const a of assignments) {
    if (!a) continue;
    const name = a.name || "Assignment";
    const isTarget =
      (targetExam.assignmentId && String(a.id) === String(targetExam.assignmentId)) ||
      name.toLowerCase() === targetExam.title.toLowerCase();

    const otherExam = mentionsOtherExam(name, targetExam, detectedExams);
    if (otherExam && !isCumulative) {
      exclusions.push({
        type: "assignment",
        id: a.id ?? null,
        name,
        reason: `Associated with ${otherExam}`,
      });
      continue;
    }

    const inWin = isInDateWindow(a.due_at, windowStart, windowEnd);
    const explicitMatch = matchesExplicitRef(name, explicitReferences);
    const isTargetStudy =
      STUDY_GUIDE_RE.test(name) &&
      (matchesCanonicalMention(name.toLowerCase(), targetExam.canonicalKey) ||
        name.toLowerCase().includes(targetExam.title.toLowerCase()));

    if (isTarget) {
      matchedAssignments.push({ ...a, reason: "Target exam assignment" });
      if (a.description) directHtmlSources.push(a.description);
    } else if (isTargetStudy || explicitMatch) {
      matchedAssignments.push({ ...a, reason: "Matches target exam study/explicit scope" });
      if (a.description) directHtmlSources.push(a.description);
    } else if (inWin === true || (isCumulative && inWin !== false)) {
      matchedAssignments.push({
        ...a,
        reason: isCumulative ? "Cumulative exam assignment scope" : "Due within exam date window",
      });
      if (a.description) directHtmlSources.push(a.description);
    } else {
      exclusions.push({
        type: "assignment",
        id: a.id ?? null,
        name,
        reason: inWin === false ? "Due outside exam date window" : "No due date and no explicit exam match",
      });
    }
  }

  const matchedQuizzes: ScopedQuiz[] = [];
  for (const q of quizzes) {
    if (!q) continue;
    const title = q.title || "Quiz";
    const isTarget =
      (targetExam.quizId && String(q.id) === String(targetExam.quizId)) ||
      title.toLowerCase() === targetExam.title.toLowerCase();

    const otherExam = mentionsOtherExam(title, targetExam, detectedExams);
    if (otherExam && !isCumulative) {
      exclusions.push({
        type: "quiz",
        id: q.id ?? null,
        name: title,
        reason: `Associated with ${otherExam}`,
      });
      continue;
    }

    const inWin = isInDateWindow(q.due_at, windowStart, windowEnd);
    const explicitMatch = matchesExplicitRef(title, explicitReferences);
    const isTargetStudy =
      STUDY_GUIDE_RE.test(title) &&
      (matchesCanonicalMention(title.toLowerCase(), targetExam.canonicalKey) ||
        title.toLowerCase().includes(targetExam.title.toLowerCase()));

    if (isTarget) {
      matchedQuizzes.push({ ...q, reason: "Target exam quiz" });
      if (q.description) directHtmlSources.push(q.description);
    } else if (isTargetStudy || explicitMatch) {
      matchedQuizzes.push({ ...q, reason: "Matches target exam study/explicit scope" });
      if (q.description) directHtmlSources.push(q.description);
    } else if (inWin === true || (isCumulative && inWin !== false)) {
      matchedQuizzes.push({
        ...q,
        reason: isCumulative ? "Cumulative exam quiz scope" : "Due within exam date window",
      });
      if (q.description) directHtmlSources.push(q.description);
    } else {
      exclusions.push({
        type: "quiz",
        id: q.id ?? null,
        name: title,
        reason: inWin === false ? "Due outside exam date window" : "No due date and no explicit exam match",
      });
    }
  }

  // Direct inline references
  const directInlineFileIds = new Set<number>();
  const directInlinePageSlugs = new Set<string>();
  for (const html of directHtmlSources) {
    const refs = extractCanvasReferences(html, courseId);
    for (const fid of refs.fileIds) directInlineFileIds.add(fid);
    for (const slug of refs.pageSlugs) directInlinePageSlugs.add(slug);
  }

  // 5. Match Pages
  const matchedPages: ScopedPage[] = [];
  const secondaryHtmlSources: string[] = [];
  for (const p of pages) {
    if (!p) continue;
    const pSlug = p.url || "";
    const pTitle = p.title || pSlug || "Page";
    const otherExam = mentionsOtherExam(pTitle, targetExam, detectedExams);

    if (otherExam && !isCumulative) {
      exclusions.push({
        type: "page",
        id: p.page_id ?? pSlug,
        name: pTitle,
        reason: `Dedicated to ${otherExam}`,
      });
      continue;
    }

    if (matchesExplicitRef(pTitle, explicitReferences.excluded)) {
      exclusions.push({
        type: "page",
        id: p.page_id ?? pSlug,
        name: pTitle,
        reason: "Explicitly excluded in exam scope notes",
      });
      continue;
    }

    const isDirectLink = directInlinePageSlugs.has(pSlug);
    const inModule = moduleInferredPageSlugs.has(pSlug);
    const explicitMatch = matchesExplicitRef(pTitle, explicitReferences);
    const mentionsTarget =
      pTitle.toLowerCase().includes(targetExam.title.toLowerCase()) ||
      matchesCanonicalMention(pTitle.toLowerCase(), targetExam.canonicalKey);
    const inWin = isInDateWindow(p.updated_at || p.created_at, windowStart, windowEnd);

    let reason: string | null = null;
    if (isDirectLink) reason = "Linked directly from exam, announcement, or scoped assignment";
    else if (mentionsTarget) reason = `Page title matches ${targetExam.title}`;
    else if (inModule) reason = "Linked inside matched module";
    else if (explicitMatch) reason = "Title matches explicit module/lecture/chapter reference";
    else if (isCumulative) reason = "Cumulative exam includes course pages";
    else if (STUDY_GUIDE_RE.test(pTitle) && inWin === true) reason = "Study resource updated in exam window";

    if (reason) {
      matchedPages.push({ ...p, reason });
      if (p.body) secondaryHtmlSources.push(p.body);
    } else {
      exclusions.push({
        type: "page",
        id: p.page_id ?? pSlug,
        name: pTitle,
        reason: "Not linked in scoped modules, announcements, or explicit exam references",
      });
    }
  }

  const pageInlineFileIds = new Set<number>();
  for (const html of secondaryHtmlSources) {
    const refs = extractCanvasReferences(html, courseId);
    for (const fid of refs.fileIds) pageInlineFileIds.add(fid);
  }

  // 6. Match and Rank Files (`essential` | `helpful`)
  const matchedFiles: ScopedFile[] = [];
  let undatedFilesSkipped = 0;

  for (const fileObj of files) {
    if (!fileObj?.id) continue;
    const fid = Number(fileObj.id);
    const name = fileObj.display_name || fileObj.filename || `file-${fid}`;
    const folderPath = (fileObj.folder_id ? folderPathMap.get(fileObj.folder_id) : undefined) ?? "";
    const fullLabel = folderPath ? `${folderPath}/${name}` : name;

    const normalizedLabel = normalizeForMatching(fullLabel);
    const otherExam = mentionsOtherExam(fullLabel, targetExam, detectedExams);
    const isStudyKeyword = STUDY_GUIDE_RE.test(normalizedLabel);
    const mentionsTarget =
      normalizedLabel.toLowerCase().includes(normalizeForMatching(targetExam.title).toLowerCase()) ||
      matchesCanonicalMention(normalizedLabel.toLowerCase(), targetExam.canonicalKey);

    if (otherExam && !mentionsTarget) {
      if (isCumulative && isStudyKeyword) {
        matchedFiles.push({
          ...fileObj,
          folderPath,
          rank: "helpful",
          reason: `Earlier exam review/solution (${otherExam}) helpful for cumulative exam`,
        });
        continue;
      }
      exclusions.push({
        type: "file",
        id: fid,
        name: fullLabel,
        reason: `Tagged for ${otherExam} rather than ${targetExam.title}`,
      });
      continue;
    }

    if (matchesExplicitRef(fullLabel, explicitReferences.excluded)) {
      exclusions.push({
        type: "file",
        id: fid,
        name: fullLabel,
        reason: "Matches explicitly excluded module/chapter/lecture",
      });
      continue;
    }

    const isDirectInline = directInlineFileIds.has(fid);
    const isPageOrModuleLinked = moduleInferredFileIds.has(fid) || pageInlineFileIds.has(fid);
    const explicitMatch = matchesExplicitRef(fullLabel, explicitReferences);
    const inWin = isInDateWindow(fileObj.updated_at || fileObj.created_at, windowStart, windowEnd);

    if (isDirectInline) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "essential",
        reason: "Directly linked in exam description or exam announcement",
      });
    } else if (mentionsTarget) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "essential",
        reason: `Filename/folder explicitly matches ${targetExam.title}`,
      });
    } else if (isStudyKeyword && (inWin !== false || isCumulative || explicitMatch)) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "essential",
        reason: "Study guide / practice / formula / solutions material in scope",
      });
    } else if (explicitMatch) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "essential",
        reason: "Matches explicit module/lecture/chapter/week reference",
      });
    } else if (isPageOrModuleLinked) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "essential",
        reason: "Attached inside a matched module or scoped wiki page",
      });
    } else if (inWin === true) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "helpful",
        reason: "Updated/uploaded during the exam date window",
      });
    } else if (isCumulative && inWin !== false) {
      matchedFiles.push({
        ...fileObj,
        folderPath,
        rank: "helpful",
        reason: "Course material included under cumulative exam scope",
      });
    } else {
      if (inWin === null) undatedFilesSkipped += 1;
      exclusions.push({
        type: "file",
        id: fid,
        name: fullLabel,
        reason:
          inWin === false
            ? "File timestamp falls outside exam date window and no explicit scope match"
            : "No timestamp or explicit/module link to target exam",
      });
    }
  }

  if (files.length === 0) {
    uncertainties.push("No course files were discovered (Files tab may be empty or hidden with no inline links).");
  }
  if (undatedFilesSkipped > 0) {
    uncertainties.push(`${undatedFilesSkipped} file(s) lacked timestamps and explicit links, so they were excluded.`);
  }

  matchedFiles.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank === "essential" ? -1 : 1;
    const nameA = a.display_name || a.filename || "";
    const nameB = b.display_name || b.filename || "";
    return nameA.localeCompare(nameB);
  });

  return {
    exam: targetExam,
    allDetectedExams: detectedExams,
    dateWindow: {
      start: windowStart,
      end: windowEnd,
      isCumulative,
    },
    explicitReferences,
    matchedModules,
    pages: matchedPages,
    files: matchedFiles,
    assignments: matchedAssignments,
    quizzes: matchedQuizzes,
    announcements: matchedAnnouncements,
    exclusions,
    uncertainties,
  };
}

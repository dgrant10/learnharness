export interface CanvasStudySettings {
  baseUrl: string;
  archiveDir: string;
  includeCompletedTerms: boolean;
  maxFileSizeMb: number;
  autoRefreshHours: number;
}

export const DEFAULT_CANVAS_STUDY_SETTINGS: CanvasStudySettings = {
  baseUrl: "https://colostate.instructure.com",
  archiveDir: "~/Documents/CSU-Canvas-Archive",
  includeCompletedTerms: false,
  maxFileSizeMb: 250,
  autoRefreshHours: 6,
};

export interface CanvasAuthStatus {
  authenticated: boolean;
  authMode: "cookie" | "token" | "none";
  baseUrl: string;
  userName?: string;
  loginId?: string;
  configFile: string;
  error?: string;
}

export interface CourseSummary {
  id: number;
  courseCode: string;
  name: string;
  term: string | null;
  currentScore: number | null;
  currentGrade: string | null;
  archivedDir: string | null;
  lastSyncedAt: string | null;
}

export interface ExamSummary {
  id: string;
  slug: string;
  title: string;
  dueAt: string | null;
  pointsPossible: number | null;
  sourceKind: "assignment" | "quiz" | "calendar" | "module" | "syllabus";
  syncedAt: string | null;
  briefPath: string | null;
}

export interface SyncExamResult {
  course: {
    id: number;
    code: string;
    name: string;
    term: string | null;
    dir: string;
  };
  exam: ExamSummary;
  briefPath: string;
  manifestPath: string;
  matchedModules: Array<{
    id: number;
    name: string;
    reason: string;
    confidence: "high" | "medium";
  }>;
  filesDownloaded: number;
  filesSkipped: number;
  filesConverted: number;
  /** Solutions/answer keys withheld from study agents (see exam-manifest.json `answerKey: true`). */
  answerKeysQuarantined?: number;
  filePaths: Array<{
    path: string;
    convertedPath?: string;
    tier: "essential" | "helpful";
    reason: string;
  }>;
  exclusions: string[];
  uncertainties: string[];
  offlineUsed: boolean;
}

export interface SyncProgressEvent {
  courseId: number;
  examQuery: string;
  message: string;
}

export interface CanvasPluginState {
  revision: number;
  settings: CanvasStudySettings;
  auth: CanvasAuthStatus;
  courses: CourseSummary[];
  selectedCourseId?: number;
  examsByCourse: Record<string, ExamSummary[]>;
  syncing?: SyncProgressEvent | null;
  lastError?: string | null;
}

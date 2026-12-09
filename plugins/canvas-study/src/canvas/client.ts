import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { CanvasAuthStatus } from "../shared/contracts.ts";

export const DEFAULT_CANVAS_URL = "https://colostate.instructure.com";
export const CHROME_APP_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export const CSU_CAMPUS_PRESETS: Record<string, string> = {
  colostate: "https://colostate.instructure.com",
  csu: "https://colostate.instructure.com",
  fortcollins: "https://colostate.instructure.com",
  "canvas.colostate.edu": "https://colostate.instructure.com",
  csupueblo: "https://csupueblo.instructure.com",
  csuglobal: "https://csuglobal.instructure.com",
  csun: "https://canvas.csun.edu",
  csulb: "https://canvas.csulb.edu",
  sdsu: "https://canvas.sdsu.edu",
  sjsu: "https://sjsu.instructure.com",
  calpoly: "https://canvas.calpoly.edu",
  csuchico: "https://canvas.csuchico.edu",
  fresnostate: "https://fresnostate.instructure.com",
  csus: "https://csus.instructure.com",
  fullerton: "https://canvas.fullerton.edu",
  sfsu: "https://canvas.sfsu.edu",
};

export function defaultConfigFile(): string {
  if (process.env.CSU_CANVAS_CONFIG_FILE) {
    return path.resolve(expandHome(process.env.CSU_CANVAS_CONFIG_FILE));
  }
  return path.join(os.homedir(), ".config", "csu-canvas", "config.json");
}

export function defaultArchiveDir(): string {
  return path.join(os.homedir(), "Documents", "CSU-Canvas-Archive");
}

export function expandHome(filepath: string): string {
  if (!filepath) return filepath;
  if (filepath === "~") return os.homedir();
  if (filepath.startsWith("~/")) return path.join(os.homedir(), filepath.slice(2));
  return filepath;
}

export function sanitizeName(name: string | null | undefined, fallback = "untitled"): string {
  const cleaned = String(name || fallback)
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, " - ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  return (cleaned || fallback).slice(0, 120);
}

export function resolveCanvasBaseUrl(inputUrlOrPreset?: string | null): string {
  const raw = (inputUrlOrPreset ?? "").trim();
  if (!raw) return DEFAULT_CANVAS_URL;
  const key = raw.toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const preset = CSU_CAMPUS_PRESETS[key];
  if (preset) return preset;
  const alnumKey = key.replace(/[^a-z0-9]/g, "");
  const alnumPreset = CSU_CAMPUS_PRESETS[alnumKey];
  if (alnumPreset) return alnumPreset;
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withProto.replace(/\/+$/, "");
}

export class CanvasAuthExpiredError extends Error {
  readonly status?: number;
  readonly url?: string;

  constructor(message = "Canvas authentication expired or redirected to SSO login.", options?: { status?: number; url?: string }) {
    super(message);
    this.name = "CanvasAuthExpiredError";
    this.status = options?.status;
    this.url = options?.url;
  }
}

export class CanvasApiError extends Error {
  readonly status: number;
  readonly endpoint: string;

  constructor(message: string, status: number, endpoint: string) {
    super(message);
    this.name = "CanvasApiError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

export interface ParsedCookieInput {
  cookie: string;
  detectedUrl: string | null;
}

/**
 * Extracts a clean Cookie header string and optional URL from a Cookie header,
 * a "Copy as cURL" command, or a raw canvas_session token value.
 */
export function parseCookieOrCurlInput(input: string): ParsedCookieInput {
  const raw = String(input || "").trim();
  if (!raw) return { cookie: "", detectedUrl: null };

  let detectedUrl: string | null = null;
  const urlMatch = raw.match(/https?:\/\/([a-zA-Z0-9.-]*instructure\.com|canvas\.colostate\.edu)/i);
  if (urlMatch?.[0]) {
    detectedUrl = resolveCanvasBaseUrl(urlMatch[0]);
  }

  if (/^\s*curl\b/i.test(raw) || raw.includes("-H ") || raw.includes("--header") || raw.includes("-b ")) {
    const dashB =
      raw.match(/(?:^|\s)(?:-b|--cookie)\s+'([^']+)'/) ||
      raw.match(/(?:^|\s)(?:-b|--cookie)\s+"([^"]+)"/) ||
      raw.match(/(?:^|\s)(?:-b|--cookie)\s+\$'([^']+)'/);
    if (dashB?.[1]) {
      return { cookie: dashB[1].trim(), detectedUrl };
    }

    const cookieHeader =
      raw.match(/(?:-H|--header)\s+'[Cc]ookie:\s*([^']+)'/) ||
      raw.match(/(?:-H|--header)\s+"[Cc]ookie:\s*([^"]+)"/) ||
      raw.match(/(?:-H|--header)\s+\$'[Cc]ookie:\s*([^']+)'/);
    if (cookieHeader?.[1]) {
      return { cookie: cookieHeader[1].trim(), detectedUrl };
    }
  }

  const cleaned = raw.replace(/^[Cc]ookie:\s*/i, "").trim();
  if (cleaned && !cleaned.includes("=")) {
    return { cookie: `canvas_session=${cleaned}`, detectedUrl };
  }
  return { cookie: cleaned, detectedUrl };
}

export function extractCsrfTokenFromCookie(cookieStr: string | null | undefined): string | null {
  if (!cookieStr) return null;
  const match = cookieStr.match(/(?:^|;\s*)_csrf_token=([^;]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export interface CanvasConfigData {
  baseUrl: string;
  token: string;
  cookie: string;
  archiveDir: string;
  configFile: string;
  authMode: "cookie" | "token" | "none";
  authenticated: boolean;
}

export function loadConfig(configFilePath?: string): CanvasConfigData {
  const configFile = configFilePath ? path.resolve(expandHome(configFilePath)) : defaultConfigFile();
  let fileConfig: Record<string, unknown> = {};
  try {
    if (fs.existsSync(configFile)) {
      const parsed: unknown = JSON.parse(fs.readFileSync(configFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        fileConfig = parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Ignore malformed config file.
  }

  const baseUrl = resolveCanvasBaseUrl(
    process.env.CSU_CANVAS_URL ||
      process.env.CANVAS_API_URL ||
      (typeof fileConfig.baseUrl === "string" ? fileConfig.baseUrl : "") ||
      DEFAULT_CANVAS_URL,
  );
  const token = (
    process.env.CSU_CANVAS_TOKEN ||
    process.env.CANVAS_API_TOKEN ||
    (typeof fileConfig.token === "string" ? fileConfig.token : "") ||
    ""
  ).trim();
  const cookie = (
    process.env.CSU_CANVAS_COOKIE ||
    process.env.CANVAS_COOKIE ||
    (typeof fileConfig.cookie === "string" ? fileConfig.cookie : "") ||
    ""
  ).trim();
  const archiveDir =
    process.env.CSU_CANVAS_ARCHIVE_DIR ||
    (typeof fileConfig.archiveDir === "string" && fileConfig.archiveDir.trim()
      ? fileConfig.archiveDir
      : defaultArchiveDir());

  const hasToken = Boolean(token);
  const hasCookie = Boolean(cookie);
  const authMode: CanvasConfigData["authMode"] = hasCookie ? "cookie" : hasToken ? "token" : "none";

  return {
    baseUrl,
    token,
    cookie,
    archiveDir,
    configFile,
    authMode,
    authenticated: hasCookie || hasToken,
  };
}

export interface SaveConfigInput {
  baseUrl?: string;
  token?: string;
  cookie?: string;
  curlCommand?: string;
  archiveDir?: string;
  configFile?: string;
}

export function saveConfig(input: SaveConfigInput): CanvasConfigData {
  const configFile = input.configFile ? path.resolve(expandHome(input.configFile)) : defaultConfigFile();
  const current = loadConfig(configFile);
  let nextCookie = current.cookie;
  let detectedUrl: string | null = null;

  if (input.curlCommand !== undefined) {
    const parsed = parseCookieOrCurlInput(input.curlCommand);
    nextCookie = parsed.cookie;
    detectedUrl = parsed.detectedUrl;
  } else if (input.cookie !== undefined) {
    const parsed = parseCookieOrCurlInput(input.cookie);
    nextCookie = parsed.cookie;
    detectedUrl = parsed.detectedUrl;
  }

  const updated = {
    baseUrl: input.baseUrl
      ? resolveCanvasBaseUrl(input.baseUrl)
      : detectedUrl || current.baseUrl || DEFAULT_CANVAS_URL,
    token: input.token !== undefined ? String(input.token).trim() : current.token,
    cookie: nextCookie,
    archiveDir: input.archiveDir ? path.resolve(expandHome(input.archiveDir)) : current.archiveDir,
    updatedAt: new Date().toISOString(),
  };

  const configDir = path.dirname(configFile);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configFile, JSON.stringify(updated, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(configFile, 0o600);
  } catch {
    // Best-effort chmod on non-POSIX filesystems.
  }
  return loadConfig(configFile);
}

export function toPublicAuthStatus(
  cfg: Pick<CanvasConfigData, "authenticated" | "authMode" | "baseUrl" | "configFile">,
  extra?: { userName?: string; loginId?: string; error?: string },
): CanvasAuthStatus {
  return {
    authenticated: cfg.authenticated,
    authMode: cfg.authMode,
    baseUrl: cfg.baseUrl,
    configFile: cfg.configFile,
    ...(extra?.userName !== undefined ? { userName: extra.userName } : {}),
    ...(extra?.loginId !== undefined ? { loginId: extra.loginId } : {}),
    ...(extra?.error !== undefined ? { error: extra.error } : {}),
  };
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel=["']next["']/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

/**
 * Strips Instructure Canvas's `while(1);` prefix when authenticated via browser session cookies.
 */
export function parseCanvasJsonText<T = unknown>(rawText: string): T {
  const cleaned = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/^while\(1\);/i, "")
    .replace(/^for\s*\(\s*;\s*;\s*\)\s*;/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

function isSsoLoginLocation(location: string, baseHost: string): boolean {
  try {
    const target = new URL(location, `https://${baseHost}`);
    const lowerPath = target.pathname.toLowerCase();
    const host = target.hostname.toLowerCase();
    if (
      host !== baseHost.toLowerCase() &&
      (host.includes("okta") ||
        host.includes("shibboleth") ||
        host.includes("duo") ||
        host.includes("login") ||
        host.includes("sso") ||
        host.includes("auth") ||
        host.includes("idp"))
    ) {
      return true;
    }
    return /(?:^|\/)(?:login|saml|shibboleth|cas|sso|oauth2\/auth)/i.test(lowerPath);
  } catch {
    return /login|saml|sso/i.test(location);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal: string | null, attempt: number, baseDelayMs: number): number {
  if (headerVal) {
    const seconds = Number(headerVal);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 10000);
    }
  }
  return Math.min(baseDelayMs * Math.pow(2, attempt), 8000);
}

export type FetchLike = typeof fetch;

export interface CanvasClientOptions {
  baseUrl?: string;
  token?: string;
  cookie?: string;
  configFile?: string;
  fetchImpl?: FetchLike;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  /** Per-request limit: whole request for API calls, time to response headers for downloads. Default 30 s. */
  requestTimeoutMs?: number;
}

export interface SafeResult<T> {
  ok: boolean;
  data: T;
  error?: string;
  status?: number | null;
  authExpired?: boolean;
}

export interface DownloadFileOptions {
  skipExisting?: boolean;
  expectedSize?: number | null;
  expectedUpdatedAt?: string | null;
  cachedUpdatedAt?: string | null;
  maxFileSizeBytes?: number | null;
  signal?: AbortSignal;
}

export interface DownloadFileResult {
  status: "downloaded" | "skipped_existing" | "skipped_size_limit" | "skipped_no_url";
  destPath: string;
  size?: number;
}

export interface CanvasProfile {
  id: number;
  name?: string;
  login_id?: string;
  primary_email?: string;
}

export class CanvasClient {
  readonly baseUrl: string;
  readonly configFile: string;
  private readonly token: string;
  private readonly cookie: string;
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly requestTimeoutMs: number;
  /** The deadline of each in-flight API response, so a stalled body maps to the same timeout error. */
  private readonly deadlines = new WeakMap<Response, AbortSignal>();

  constructor(options: CanvasClientOptions = {}) {
    const cfg = loadConfig(options.configFile);
    this.configFile = cfg.configFile;
    this.baseUrl = resolveCanvasBaseUrl(options.baseUrl || cfg.baseUrl);
    this.token = (options.token !== undefined ? options.token : cfg.token).trim();
    this.cookie = (
      options.cookie !== undefined ? parseCookieOrCurlInput(options.cookie).cookie : cfg.cookie
    ).trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRetries = options.maxRetries ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 300;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;

    if (!this.token && !this.cookie) {
      throw new CanvasAuthExpiredError(
        `No Canvas authentication configured for ${this.baseUrl}. Connect with Chrome Login or paste a cookie / cURL command.`,
      );
    }
  }

  getAuthHeaders(includeJsonAccept = true): Record<string, string> {
    const headers: Record<string, string> = {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    };
    if (includeJsonAccept) {
      headers.Accept = "application/json, text/javascript, application/json+canvas-string-ids, */*; q=0.01";
      headers["X-Requested-With"] = "XMLHttpRequest";
    }
    if (this.cookie) {
      headers.Cookie = this.cookie;
      const csrf = extractCsrfTokenFromCookie(this.cookie);
      if (csrf) {
        headers["X-CSRF-Token"] = csrf;
      }
    } else if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  buildUrl(endpoint: string, params: Record<string, unknown> = {}): string {
    const url = endpoint.startsWith("http")
      ? new URL(endpoint)
      : new URL(
          endpoint.startsWith("/api/") ? endpoint : `/api/v1/${endpoint.replace(/^\/+/, "")}`,
          this.baseUrl,
        );

    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          url.searchParams.append(`${k}[]`, String(item));
        }
      } else {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  /** One fetch with a deadline. `headersOnly` releases the timer once headers arrive, so a large download may keep streaming. */
  private async fetchTimed(url: string, init: RequestInit, endpoint: string, headersOnly = false): Promise<Response> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.requestTimeoutMs);
    timer.unref?.();
    const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
    try {
      const res = await this.fetchImpl(url, { ...init, signal });
      if (headersOnly) clearTimeout(timer);
      else this.deadlines.set(res, deadline.signal);
      return res;
    } catch (err) {
      if (deadline.signal.aborted && !init.signal?.aborted) {
        throw this.timeoutError(endpoint);
      }
      throw err;
    } finally {
      if (headersOnly) clearTimeout(timer);
    }
  }

  private timeoutError(endpoint: string): CanvasApiError {
    return new CanvasApiError(`Canvas timed out after ${Math.round(this.requestTimeoutMs / 1000)}s on ${endpoint}`, 504, endpoint);
  }

  /** Reads a response body; a stall past the request deadline is the timeout error, not a raw abort. */
  private async readText(res: Response, endpoint: string, signal?: AbortSignal): Promise<string> {
    try {
      return await res.text();
    } catch (err) {
      if (this.deadlines.get(res)?.aborted && !signal?.aborted) throw this.timeoutError(endpoint);
      throw err;
    }
  }

  private async fetchJsonResponse(url: string, endpoint: string, signal?: AbortSignal): Promise<Response> {
    const baseHost = new URL(this.baseUrl).hostname;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let currentUrl = url;
      let res: Response | null = null;

      for (let hop = 0; hop < 4; hop += 1) {
        res = await this.fetchTimed(currentUrl, {
          headers: this.getAuthHeaders(true),
          redirect: "manual",
          signal,
        }, endpoint);

        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location || isSsoLoginLocation(location, baseHost)) {
            throw new CanvasAuthExpiredError(
              `Canvas session expired (redirected to login from ${endpoint}).`,
              { status: res.status, url: location ?? currentUrl },
            );
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        break;
      }

      if (!res) {
        throw new CanvasApiError(`No response received for ${endpoint}`, 0, endpoint);
      }

      if (res.status === 401) {
        throw new CanvasAuthExpiredError(`Canvas authentication expired (401 on ${endpoint}).`, {
          status: 401,
          url: currentUrl,
        });
      }

      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/html")) {
        const snippet = (await this.readText(res, endpoint, signal)).slice(0, 400);
        if (
          res.status === 403 ||
          /login|saml|shibboleth|instructure|sign\s*in|csrf/i.test(snippet)
        ) {
          throw new CanvasAuthExpiredError(
            `Canvas returned an HTML login/SSO page on ${endpoint}; re-authentication required.`,
            { status: res.status, url: currentUrl },
          );
        }
        throw new CanvasApiError(
          `Unexpected HTML response (${res.status}) on ${endpoint}`,
          res.status,
          endpoint,
        );
      }

      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        const delay = parseRetryAfterMs(res.headers.get("retry-after"), attempt, this.retryBaseDelayMs);
        await sleep(delay, signal);
        continue;
      }

      return res;
    }

    throw new CanvasApiError(`Exhausted retries on ${endpoint}`, 503, endpoint);
  }

  async requestJson<T = unknown>(
    endpoint: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const url = this.buildUrl(endpoint, params);
    const res = await this.fetchJsonResponse(url, endpoint, signal);
    const text = await this.readText(res, endpoint, signal);
    if (!res.ok) {
      throw new CanvasApiError(
        `Canvas API ${res.status} ${res.statusText} on ${endpoint}: ${text.slice(0, 300)}`,
        res.status,
        endpoint,
      );
    }
    return parseCanvasJsonText<T>(text);
  }

  async getPaginated<T = unknown>(
    endpoint: string,
    params: Record<string, unknown> = {},
    maxPages = 50,
    signal?: AbortSignal,
  ): Promise<T[]> {
    const initialParams = { per_page: 100, ...params };
    let nextUrl: string | null = this.buildUrl(endpoint, initialParams);
    const results: T[] = [];
    let page = 0;

    while (nextUrl && page < maxPages) {
      page += 1;
      const res = await this.fetchJsonResponse(nextUrl, endpoint, signal);
      const text = await this.readText(res, endpoint, signal);
      if (!res.ok) {
        throw new CanvasApiError(
          `Canvas API ${res.status} ${res.statusText} on ${endpoint}: ${text.slice(0, 300)}`,
          res.status,
          endpoint,
        );
      }
      const data = parseCanvasJsonText<T[] | T>(text);
      if (Array.isArray(data)) {
        results.push(...data);
      } else if (data && typeof data === "object") {
        results.push(data);
        break;
      }
      nextUrl = parseNextLink(res.headers.get("link"));
    }
    return results;
  }

  async safeRequestJson<T = unknown>(
    endpoint: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<SafeResult<T | null>> {
    try {
      const data = await this.requestJson<T>(endpoint, params, signal);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        data: null,
        error: err instanceof Error ? err.message : String(err),
        status: err instanceof CanvasAuthExpiredError || err instanceof CanvasApiError ? (err.status ?? null) : null,
        authExpired: err instanceof CanvasAuthExpiredError,
      };
    }
  }

  async safeGetPaginated<T = unknown>(
    endpoint: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<SafeResult<T[]>> {
    try {
      const data = await this.getPaginated<T>(endpoint, params, 50, signal);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        data: [],
        error: err instanceof Error ? err.message : String(err),
        status: err instanceof CanvasAuthExpiredError || err instanceof CanvasApiError ? (err.status ?? null) : null,
        authExpired: err instanceof CanvasAuthExpiredError,
      };
    }
  }

  async downloadFile(
    downloadUrl: string | null | undefined,
    destPath: string,
    options: DownloadFileOptions = {},
  ): Promise<DownloadFileResult> {
    if (!downloadUrl) return { status: "skipped_no_url", destPath };

    const {
      skipExisting = true,
      expectedSize = null,
      expectedUpdatedAt = null,
      cachedUpdatedAt = null,
      maxFileSizeBytes = null,
      signal,
    } = options;

    if (maxFileSizeBytes && expectedSize && expectedSize > maxFileSizeBytes) {
      return { status: "skipped_size_limit", destPath, size: expectedSize };
    }

    if (skipExisting && fs.existsSync(destPath)) {
      const stat = fs.statSync(destPath);
      const sizeMatches = expectedSize != null ? stat.size === expectedSize : stat.size > 0;
      let updatedAtMatches = true;
      if (expectedUpdatedAt) {
        if (cachedUpdatedAt) {
          updatedAtMatches = cachedUpdatedAt === expectedUpdatedAt;
        } else {
          const expectedTs = Date.parse(expectedUpdatedAt);
          if (!Number.isNaN(expectedTs)) {
            updatedAtMatches = stat.mtimeMs >= expectedTs;
          }
        }
      }
      if (sizeMatches && updatedAtMatches) {
        return { status: "skipped_existing", destPath, size: stat.size };
      }
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const baseHost = new URL(this.baseUrl).hostname;

    let res: Response | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      let currentUrl = downloadUrl.startsWith("http")
        ? downloadUrl
        : new URL(downloadUrl, this.baseUrl).toString();
      res = null;

      for (let hop = 0; hop < 6; hop += 1) {
        const targetHost = new URL(currentUrl).hostname;
        const isCanvasHost =
          targetHost === baseHost ||
          targetHost.endsWith(".instructure.com") ||
          targetHost.endsWith(".colostate.edu");

        res = await this.fetchTimed(currentUrl, {
          headers: isCanvasHost
            ? this.getAuthHeaders(false)
            : { "User-Agent": "LearnHarness-Canvas-Study/1.0" },
          redirect: "manual",
          signal,
        }, "file download", true);

        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) break;
          if (isCanvasHost && isSsoLoginLocation(location, baseHost)) {
            throw new CanvasAuthExpiredError("Canvas session expired while downloading file.", {
              status: res.status,
              url: location,
            });
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        break;
      }

      if (!res) break;
      if (res.status === 401) {
        throw new CanvasAuthExpiredError("Canvas authentication expired while downloading file (401).", {
          status: 401,
          url: currentUrl,
        });
      }
      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        const delay = parseRetryAfterMs(res.headers.get("retry-after"), attempt, this.retryBaseDelayMs);
        await sleep(delay, signal);
        continue;
      }
      break;
    }

    if (!res || !res.ok || !res.body) {
      throw new Error(`Failed to download file (${res ? `${res.status} ${res.statusText}` : "no response"})`);
    }

    const tmpPath = `${destPath}.part`;
    // A download may be large, but it must keep moving: no bytes for a full timeout is a stall.
    const idle = new AbortController();
    const idleMs = this.requestTimeoutMs;
    let idleTimer = setTimeout(() => idle.abort(), idleMs);
    const watchdog = new Transform({
      transform(chunk, _encoding, callback) {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => idle.abort(), idleMs);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(res.body as unknown as NodeReadableStream<Uint8Array>),
        watchdog,
        fs.createWriteStream(tmpPath),
        { signal: idle.signal },
      );
    } catch (err) {
      if (idle.signal.aborted && !signal?.aborted) throw this.timeoutError("file download");
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }
    fs.renameSync(tmpPath, destPath);
    const stat = fs.statSync(destPath);
    return { status: "downloaded", destPath, size: stat.size };
  }

  async getProfile(signal?: AbortSignal): Promise<CanvasProfile> {
    return this.requestJson<CanvasProfile>("users/self/profile", {}, signal);
  }

  async listCourses<T = unknown>(
    options: { includeCompleted?: boolean; signal?: AbortSignal } = {},
  ): Promise<T[]> {
    const state = options.includeCompleted ? ["available", "completed", "unpublished"] : ["available"];
    const courses = await this.getPaginated<T & { access_restricted_by_date?: boolean; name?: string }>(
      "courses",
      {
        include: ["term", "total_scores", "syllabus_body", "teachers", "favorites"],
        state,
      },
      50,
      options.signal,
    );
    return courses.filter((c) => c && !c.access_restricted_by_date && c.name);
  }
}

export interface InteractiveBrowserLoginOptions {
  baseUrl?: string;
  timeoutSec?: number;
  headless?: boolean;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
  configFile?: string;
  chromeProfileDir?: string;
  chromeBin?: string;
}

export interface InteractiveLoginResult {
  authenticated: true;
  authMode: "cookie";
  baseUrl: string;
  user: {
    id: number;
    name?: string;
    loginId?: string;
    email?: string;
  };
}

/**
 * Launches Chrome with CDP against the Canvas base URL, polls until `canvas_session`
 * authenticates against `/api/v1/users/self/profile`, and saves config.json (0600).
 */
export async function interactiveBrowserLogin(
  options: InteractiveBrowserLoginOptions = {},
): Promise<InteractiveLoginResult> {
  const configFile = options.configFile ? path.resolve(expandHome(options.configFile)) : defaultConfigFile();
  const cfg = loadConfig(configFile);
  const targetBaseUrl = resolveCanvasBaseUrl(options.baseUrl || cfg.baseUrl);
  const chromeBin = options.chromeBin ?? CHROME_APP_BIN;
  const timeoutSec = options.timeoutSec ?? 180;
  const profileDir =
    options.chromeProfileDir ?? path.join(path.dirname(configFile), "chrome-profile");

  if (!fs.existsSync(chromeBin)) {
    throw new Error(
      `Google Chrome not found at ${chromeBin}. Use "Paste Cookie / Copy as cURL" instead.`,
    );
  }

  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const portFile = path.join(profileDir, "DevToolsActivePort");
  try {
    if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
  } catch {
    // Ignore stale DevToolsActivePort cleanup errors.
  }

  options.onProgress?.(`Opening Google Chrome to ${targetBaseUrl}... Sign in if prompted.`);

  const args = [
    `--user-data-dir=${profileDir}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1100,820",
    ...(options.headless ? ["--headless=new"] : []),
    `${targetBaseUrl}/profile/settings`,
  ];

  const chromeProc = spawn(chromeBin, args, { stdio: "ignore", detached: false });

  try {
    let wsUrl: string | null = null;
    for (let i = 0; i < 60; i += 1) {
      options.signal?.throwIfAborted();
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
        const portLine = lines[0]?.trim();
        const pathLine = lines[1]?.trim();
        if (portLine && Number(portLine) > 0 && pathLine) {
          wsUrl = `ws://127.0.0.1:${portLine}${pathLine}`;
          break;
        }
      }
      await sleep(250, options.signal);
    }

    if (!wsUrl) {
      throw new Error("Timed out waiting for Chrome DevToolsActivePort to initialize.");
    }

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", (ev) => reject(new Error(`CDP WebSocket error: ${String(ev)}`)), {
        once: true,
      });
    });

    let msgId = 0;
    const callCdp = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = ++msgId;
        const timer = setTimeout(() => {
          ws.removeEventListener("message", handler);
          reject(new Error(`CDP timeout on ${method}`));
        }, 5000);
        const handler = (event: MessageEvent) => {
          try {
            const data = JSON.parse(String(event.data)) as {
              id?: number;
              error?: { message?: string };
              result?: Record<string, unknown>;
            };
            if (data.id === id) {
              clearTimeout(timer);
              ws.removeEventListener("message", handler);
              if (data.error) reject(new Error(data.error.message ?? "CDP error"));
              else resolve(data.result ?? {});
            }
          } catch {
            // Ignore unrelated frames.
          }
        };
        ws.addEventListener("message", handler);
        ws.send(JSON.stringify({ id, method, params }));
      });

    const deadline = Date.now() + timeoutSec * 1000;
    const targetHostname = new URL(targetBaseUrl).hostname;

    while (Date.now() < deadline) {
      options.signal?.throwIfAborted();
      if (chromeProc.exitCode !== null) {
        throw new Error("Chrome login window was closed before Canvas login completed.");
      }

      try {
        const res = await callCdp("Storage.getCookies");
        const cookies = Array.isArray(res.cookies)
          ? (res.cookies as Array<{ name?: string; value?: string; domain?: string }>)
          : [];
        const domainCookies = cookies.filter(
          (c) =>
            c.domain &&
            c.name &&
            c.value &&
            (targetHostname.endsWith(c.domain.replace(/^\./, "")) ||
              c.domain.includes("instructure.com") ||
              c.domain.includes("colostate.edu")),
        );

        const hasSession = domainCookies.some((c) => c.name === "canvas_session" && c.value);
        if (hasSession) {
          const cookieHeader = domainCookies.map((c) => `${c.name}=${c.value}`).join("; ");
          try {
            const testClient = new CanvasClient({
              baseUrl: targetBaseUrl,
              cookie: cookieHeader,
              configFile,
            });
            const profile = await testClient.getProfile(options.signal);
            if (profile?.id) {
              saveConfig({ baseUrl: targetBaseUrl, cookie: cookieHeader, configFile });
              try {
                await callCdp("Browser.close");
                ws.close();
              } catch {
                // Ignore browser close errors after capturing cookies.
              }
              return {
                authenticated: true,
                authMode: "cookie",
                baseUrl: targetBaseUrl,
                user: {
                  id: profile.id,
                  name: profile.name,
                  loginId: profile.login_id,
                  email: profile.primary_email,
                },
              };
            }
          } catch {
            // Session cookie not yet authenticated against API; continue polling.
          }
        }
      } catch {
        // Ignore transient CDP errors during SSO/Duo navigation.
      }

      await sleep(2000, options.signal);
    }

    throw new Error(`Timed out after ${timeoutSec}s waiting for Canvas login.`);
  } finally {
    try {
      if (chromeProc.exitCode === null) chromeProc.kill("SIGTERM");
    } catch {
      // Ignore termination errors.
    }
  }
}

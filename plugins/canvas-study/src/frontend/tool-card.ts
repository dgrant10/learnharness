import type { PluginToolRenderProps } from "learnharness-plugin-api";
import type { SyncExamResult } from "../shared/contracts.ts";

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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseInputInfo(input: unknown): { course?: string; examQuery?: string; offline?: boolean } {
  const rec = asRecord(input);
  if (!rec) return {};
  const course =
    typeof rec.course === "string" || typeof rec.course === "number"
      ? String(rec.course)
      : undefined;
  const examQuery = typeof rec.examQuery === "string" ? rec.examQuery : undefined;
  const offline = typeof rec.offline === "boolean" ? rec.offline : undefined;
  return { course, examQuery, offline };
}

function isSyncExamResult(value: unknown): value is SyncExamResult {
  const rec = asRecord(value);
  if (!rec) return false;
  const course = asRecord(rec.course);
  const exam = asRecord(rec.exam);
  return (
    course !== null &&
    typeof course.name === "string" &&
    typeof course.code === "string" &&
    exam !== null &&
    typeof exam.title === "string" &&
    typeof rec.briefPath === "string" &&
    Array.isArray(rec.matchedModules) &&
    typeof rec.filesDownloaded === "number" &&
    typeof rec.filesSkipped === "number" &&
    typeof rec.filesConverted === "number"
  );
}

function extractSyncResult(tool: PluginToolRenderProps): SyncExamResult | null {
  const candidates: unknown[] = [tool.result?.details, tool.output];
  if (typeof tool.output === "string") {
    try {
      candidates.push(JSON.parse(tool.output));
    } catch {
      // Plain text output falls back below.
    }
  }
  const textBlocks = tool.result?.content
    ?.filter((block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string");
  if (textBlocks?.length) {
    const joined = textBlocks.map(block => block.text).join("\n");
    try {
      candidates.push(JSON.parse(joined));
    } catch {
      // Ignore non-JSON text blocks.
    }
  }
  for (const candidate of candidates) {
    if (isSyncExamResult(candidate)) return candidate;
    const rec = asRecord(candidate);
    if (rec && isSyncExamResult(rec.result)) return rec.result;
  }
  return null;
}

function extractFallbackText(tool: PluginToolRenderProps): string {
  if (typeof tool.output === "string" && tool.output.trim()) return tool.output;
  const text = tool.result?.content
    ?.filter((block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string")
    .map(block => block.text)
    .join("\n")
    .trim();
  if (text) return text;
  if (tool.output !== undefined) {
    try {
      return JSON.stringify(tool.output, null, 2);
    } catch {
      return String(tool.output);
    }
  }
  return "Exam sync completed.";
}

function renderStreamingCard(doc: Document, root: HTMLElement, tool: PluginToolRenderProps): void {
  const { course, examQuery, offline } = parseInputInfo(tool.input);
  const header = el(doc, "div", "cs-tool-header");
  header.append(
    el(doc, "span", "cs-tool-title", "Canvas Exam Sync"),
    el(doc, "span", "cs-tool-status cs-tool-status-pending", tool.state === "input-streaming" ? "Preparing..." : "Syncing..."),
  );
  root.append(header);

  const meta = el(doc, "div", "cs-tool-meta");
  if (course) meta.append(el(doc, "span", "cs-tool-pill", `Course: ${course}`));
  if (examQuery) meta.append(el(doc, "span", "cs-tool-pill", `Exam: ${examQuery}`));
  if (offline) meta.append(el(doc, "span", "cs-tool-pill", "Offline"));
  if (meta.childNodes.length > 0) root.append(meta);
  else root.append(el(doc, "p", "cs-muted", "Gathering course materials and building EXAM_BRIEF.md..."));
}

function renderErrorCard(doc: Document, root: HTMLElement, tool: PluginToolRenderProps): void {
  const { course, examQuery } = parseInputInfo(tool.input);
  const header = el(doc, "div", "cs-tool-header");
  header.append(
    el(doc, "span", "cs-tool-title", "Canvas Exam Sync"),
    el(doc, "span", "cs-tool-status cs-tool-status-error", "Failed"),
  );
  root.append(header);

  if (course || examQuery) {
    const meta = el(doc, "div", "cs-tool-meta");
    if (course) meta.append(el(doc, "span", "cs-tool-pill", `Course: ${course}`));
    if (examQuery) meta.append(el(doc, "span", "cs-tool-pill", `Exam: ${examQuery}`));
    root.append(meta);
  }

  const message =
    tool.errorText?.trim() ||
    extractFallbackText(tool) ||
    "Canvas exam sync failed.";
  const errEl = el(doc, "p", "cs-error cs-tool-error", message);
  errEl.setAttribute("role", "alert");
  root.append(errEl);
}

function renderOutputCard(doc: Document, root: HTMLElement, tool: PluginToolRenderProps): void {
  const result = extractSyncResult(tool);
  if (!result) {
    const header = el(doc, "div", "cs-tool-header");
    header.append(
      el(doc, "span", "cs-tool-title", "Canvas Exam Sync"),
      el(doc, "span", "cs-tool-status cs-tool-status-ok", "Completed"),
    );
    root.append(header);
    root.append(el(doc, "pre", "cs-tool-fallback", extractFallbackText(tool)));
    return;
  }

  const header = el(doc, "div", "cs-tool-header");
  const titleWrap = el(doc, "div", "cs-tool-heading-group");
  titleWrap.append(
    el(doc, "div", "cs-tool-course", `${result.course.code} — ${result.course.name}`),
    el(doc, "div", "cs-tool-title", result.exam.title),
  );
  header.append(
    titleWrap,
    el(
      doc,
      "span",
      "cs-tool-status cs-tool-status-ok",
      result.offlineUsed ? "Synced (Offline)" : "Synced",
    ),
  );
  root.append(header);

  const stats = el(doc, "div", "cs-tool-stats");
  stats.append(
    el(doc, "span", "cs-tool-stat", `Downloaded: ${result.filesDownloaded}`),
    el(doc, "span", "cs-tool-stat", `Converted: ${result.filesConverted}`),
    el(doc, "span", "cs-tool-stat", `Skipped: ${result.filesSkipped}`),
  );
  root.append(stats);

  if (result.matchedModules.length > 0) {
    const modulesSection = el(doc, "div", "cs-tool-section");
    modulesSection.append(el(doc, "div", "cs-tool-section-label", "Matched Modules"));
    const list = el(doc, "ul", "cs-tool-modules");
    for (const mod of result.matchedModules) {
      const item = el(doc, "li", "cs-tool-module-item");
      const line = el(doc, "div", "cs-tool-module-head");
      line.append(
        el(doc, "span", "cs-tool-module-name", mod.name),
        el(doc, "span", `cs-tool-confidence cs-tool-confidence-${mod.confidence}`, mod.confidence),
      );
      item.append(line);
      if (mod.reason) {
        item.append(el(doc, "div", "cs-tool-module-reason", mod.reason));
      }
      list.append(item);
    }
    modulesSection.append(list);
    root.append(modulesSection);
  }

  const briefSection = el(doc, "div", "cs-tool-section cs-tool-brief");
  briefSection.append(
    el(doc, "span", "cs-tool-section-label", "Exam Brief: "),
    el(doc, "code", "cs-code-path", result.briefPath),
  );
  root.append(briefSection);

  if (result.uncertainties.length > 0) {
    const warnBox = el(doc, "div", "cs-tool-uncertainties");
    warnBox.append(el(doc, "div", "cs-tool-section-label", "Uncertainties"));
    const warnList = el(doc, "ul", "cs-tool-uncertainty-list");
    for (const item of result.uncertainties) {
      warnList.append(el(doc, "li", undefined, item));
    }
    warnBox.append(warnList);
    root.append(warnBox);
  }
}

export function mountCanvasToolCard(container: HTMLElement, tool: PluginToolRenderProps): () => void {
  const doc = container.ownerDocument;
  const root = el(doc, "div", "cs-tool-card");
  root.dataset.state = tool.state;
  root.dataset.toolName = tool.toolName;

  if (tool.state === "input-streaming" || tool.state === "input-available") {
    renderStreamingCard(doc, root, tool);
  } else if (tool.state === "output-error" || tool.result?.isError) {
    renderErrorCard(doc, root, tool);
  } else {
    renderOutputCard(doc, root, tool);
  }

  container.replaceChildren(root);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    tool.signal.removeEventListener("abort", dispose);
    root.remove();
  };
  if (tool.signal.aborted) {
    dispose();
  } else {
    tool.signal.addEventListener("abort", dispose, { once: true });
  }
  return dispose;
}

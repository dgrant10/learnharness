export interface ExtractedCanvasReferences {
  fileIds: number[];
  pageSlugs: string[];
}

export function stripHtmlTags(html: string | null | undefined): string {
  if (!html || typeof html !== "string") return "";
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<td[^>]*>/gi, " | ")
    .replace(/<th[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlToMarkdown(html: string | null | undefined): string {
  if (!html || typeof html !== "string") return "";
  let text = html;
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n");
  text = text.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n");
  text = text.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n");
  text = text.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n");
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/p>/gi, "\n\n");
  text = text.replace(/<\/div>/gi, "\n");
  text = text.replace(/<\/tr>/gi, "\n");
  text = text.replace(/<td[^>]*>([\s\S]*?)<\/td>/gi, " | $1");
  text = text.replace(/<th[^>]*>([\s\S]*?)<\/th>/gi, " | **$1**");
  text = text.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
  text = text.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**");
  text = text.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");
  text = text.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");
  text = text.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, "\n```\n$1\n```\n");
  text = text.replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
  text = text.replace(/<[^>]+>/g, "");
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text;
}

/**
 * Parses `/courses/:id/files/:fid`, `data-api-endpoint=".../files/:fid"`,
 * and `/courses/:id/pages/:slug` from Canvas HTML fields.
 */
export function extractCanvasReferences(
  html: string | null | undefined,
  courseId: number | string | null = null,
): ExtractedCanvasReferences {
  const fileIds: number[] = [];
  const pageSlugs: string[] = [];
  const seenFiles = new Set<number>();
  const seenPages = new Set<string>();

  if (!html || typeof html !== "string") {
    return { fileIds, pageSlugs };
  }

  const targetCourseId =
    courseId !== null && courseId !== undefined && String(courseId).trim() !== ""
      ? String(courseId).trim()
      : null;

  const addFile = (idStr: string | undefined) => {
    if (!idStr) return;
    const id = Number(idStr);
    if (Number.isInteger(id) && id > 0 && !seenFiles.has(id)) {
      seenFiles.add(id);
      fileIds.push(id);
    }
  };

  const addPage = (rawSlug: string | undefined) => {
    if (!rawSlug) return;
    let slug = String(rawSlug).replace(/\/+$/, "");
    try {
      slug = decodeURIComponent(slug);
    } catch {
      // Preserve raw slug when percent-encoding is malformed.
    }
    if (!slug || /^(?:edit|history|revisions?)$/i.test(slug)) return;
    if (!seenPages.has(slug)) {
      seenPages.add(slug);
      pageSlugs.push(slug);
    }
  };

  // 1. /courses/<id>/files/<fileId>
  const courseFileRegex = /\/courses\/(\d+)\/files\/(\d+)(?=[/?#"'\s<>]|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = courseFileRegex.exec(html)) !== null) {
    if (!targetCourseId || match[1] === targetCourseId) {
      addFile(match[2]);
    }
  }

  // 2. data-api-endpoint=".../files/<fileId>" or ".../courses/<id>/pages/<slug>"
  const apiEndpointRegex = /data-api-endpoint=["']([^"']+)["']/gi;
  while ((match = apiEndpointRegex.exec(html)) !== null) {
    const endpoint = (match[1] ?? "").replace(/&amp;/g, "&");
    const courseMatch = endpoint.match(/\/courses\/(\d+)\/files\/(\d+)(?=[/?#]|$)/i);
    if (courseMatch) {
      if (!targetCourseId || courseMatch[1] === targetCourseId) {
        addFile(courseMatch[2]);
      }
      continue;
    }
    const genericFileMatch = endpoint.match(/\/files\/(\d+)(?=[/?#]|$)/i);
    if (genericFileMatch) {
      addFile(genericFileMatch[1]);
    }
    const endpointPageMatch = endpoint.match(/\/courses\/(\d+)\/pages\/([^/?#"'\s<>]+)/i);
    if (endpointPageMatch && (!targetCourseId || endpointPageMatch[1] === targetCourseId)) {
      addPage(endpointPageMatch[2]);
    }
  }

  // 3. /courses/<id>/pages/<slug>
  const coursePageRegex = /\/courses\/(\d+)\/pages\/([^/?#"'\s<>]+)/gi;
  while ((match = coursePageRegex.exec(html)) !== null) {
    if (!targetCourseId || match[1] === targetCourseId) {
      addPage(match[2]);
    }
  }

  fileIds.sort((a, b) => a - b);
  return { fileIds, pageSlugs };
}

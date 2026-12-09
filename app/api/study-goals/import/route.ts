import { STUDY_IMPORT_MAX_BYTES, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";

/** POST /api/study-goals/import (multipart `files`) — PDF, Markdown or text.
 *  Sources are keyed by the SHA-256 of their bytes: re-importing is a no-op. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(req, STUDY_IMPORT_MAX_BYTES + 1024 * 1024);
	} catch (err) {
		const oversized = err instanceof FormBodyLimitError;
		return Response.json({ error: oversized ? "Too big. Max 25 MB." : "Could not read the upload." }, { status: oversized ? 413 : 400 });
	}
	const files = form.getAll("files").filter((f): f is File => f instanceof File);
	if (files.length === 0) return Response.json({ error: "no files" }, { status: 400 });
	if (files.reduce((n, f) => n + f.size, 0) > STUDY_IMPORT_MAX_BYTES) return Response.json({ error: "Too big. Max 25 MB." }, { status: 413 });
	try {
		const inputs = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
		return Response.json(await studyGoalsService().importFiles(inputs));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

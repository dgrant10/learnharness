import { serverNow, StudyGoalsError, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";

/** POST /api/study-goals/practice-exams/import (multipart `files`, one or more *.exam.json).
 *  Each file attaches to the Study Goal whose course matches its goalMatch; a file that
 *  fails reports its own error and does not stop the others. */
export const dynamic = "force-dynamic";

const MAX_BYTES = 2 * 1024 * 1024;

export async function POST(req: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(req, 10 * MAX_BYTES);
	} catch (err) {
		const oversized = err instanceof FormBodyLimitError;
		return Response.json({ error: oversized ? "Too big." : "Could not read the upload." }, { status: oversized ? 413 : 400 });
	}
	const files = form.getAll("files").filter((f): f is File => f instanceof File);
	if (files.length === 0) return Response.json({ error: "no files" }, { status: 400 });
	try {
		const service = studyGoalsService();
		const results = await Promise.all(files.map(async (file) => {
			try {
				if (file.size > MAX_BYTES) throw new StudyGoalsError("Too big. Max 2 MB per exam file.", 413);
				return { name: file.name, ...service.importPracticeExam(await file.text(), serverNow()) };
			} catch (err) {
				if (err instanceof StudyGoalsError) return { name: file.name, error: err.message };
				throw err;
			}
		}));
		return Response.json({ results });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

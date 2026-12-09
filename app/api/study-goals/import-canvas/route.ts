import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/import-canvas {folder} — a Canvas Study exam folder
 *  (exam-manifest.json + EXAM_BRIEF.md), read through the file-access policy.
 *  Answer keys (answerKey: true or an _answer-keys path segment) are skipped. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const body = (await req.json().catch(() => ({}))) as { folder?: unknown; tz?: unknown };
		if (typeof body.folder !== "string" || !body.folder.trim()) return Response.json({ error: "Enter the exam folder path." }, { status: 400 });
		return Response.json(await studyGoalsService().importCanvas(body.folder.trim(), typeof body.tz === "string" ? body.tz : undefined));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

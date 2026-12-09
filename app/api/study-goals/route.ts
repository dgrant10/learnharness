import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** GET /api/study-goals?tz=Area/City — the Today queue, goals and progress.
 *  Reading also records any new practice evidence (idempotent). */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	try {
		const tz = new URL(req.url).searchParams.get("tz") ?? "";
		return Response.json(studyGoalsService().today(serverNow(), tz));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

/** PUT /api/study-goals {dailyMinutes?, blockMinutes?} — the daily budget. */
export async function PUT(req: Request) {
	try {
		const body = (await req.json().catch(() => ({}))) as { dailyMinutes?: number; blockMinutes?: number };
		return Response.json({ settings: studyGoalsService().updateSettings({ dailyMinutes: body.dailyMinutes, blockMinutes: body.blockMinutes }) });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

import { iosScopedResponse, iosToday, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** GET /api/study-goals?tz=Area/City — the Today queue, goals and progress.
 *  Reading also records any new practice evidence (idempotent). */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	return iosScopedResponse(req, async (remote) => {
		try {
			const tz = new URL(req.url).searchParams.get("tz") ?? "";
			const result = studyGoalsService().today(serverNow(), tz);
			return Response.json(remote ? iosToday(result) : result);
		} catch (err) {
			return studyGoalsErrorResponse(err, remote);
		}
	});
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

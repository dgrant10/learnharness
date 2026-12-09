import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/proposals {sourceIds} — propose date, format, weights
 *  and skills (cheap model slot). Cached by source bytes + parser/schema version. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const body = (await req.json().catch(() => ({}))) as { sourceIds?: unknown };
		const ids = Array.isArray(body.sourceIds) ? body.sourceIds.filter((id): id is string => typeof id === "string") : [];
		return Response.json(await studyGoalsService().propose(ids, req.signal));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

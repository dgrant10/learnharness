import { iosScopedResponse, iosLaunch, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/launch {goalId, skillId, type?, tz} — opens (or resumes)
 *  the block's one Teaching or Practice chat and returns its opening text. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	return iosScopedResponse(req, async (remote) => {
		try {
			const body = (await req.json().catch(() => ({}))) as { goalId?: unknown; skillId?: unknown; type?: unknown; tz?: unknown };
			if (typeof body.goalId !== "string" || typeof body.skillId !== "string") return Response.json({ error: "goalId and skillId are required" }, { status: 400 });
			const type = body.type === "teach" || body.type === "practice" ? body.type : undefined;
			const result = studyGoalsService().launch({ goalId: body.goalId, skillId: body.skillId, type, omitSourceReferences: remote }, serverNow(), typeof body.tz === "string" ? body.tz : "");
			return Response.json(remote ? iosLaunch(result) : result);
		} catch (err) {
			return studyGoalsErrorResponse(err, remote);
		}
	});
}

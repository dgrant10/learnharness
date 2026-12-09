import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/launch {goalId, skillId, type?, tz} — opens (or resumes)
 *  the block's one Teaching or Practice chat and returns its opening text. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const body = (await req.json().catch(() => ({}))) as { goalId?: unknown; skillId?: unknown; type?: unknown; tz?: unknown };
		if (typeof body.goalId !== "string" || typeof body.skillId !== "string") return Response.json({ error: "goalId and skillId are required" }, { status: 400 });
		const type = body.type === "teach" || body.type === "practice" ? body.type : undefined;
		return Response.json(studyGoalsService().launch({ goalId: body.goalId, skillId: body.skillId, type }, serverNow(), typeof body.tz === "string" ? body.tz : ""));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

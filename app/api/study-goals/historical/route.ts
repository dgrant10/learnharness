import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/historical {chatId, goalId, skillId} — explicitly map an
 *  older practice chat onto a skill. Informs priority only; never grants Verified. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const body = (await req.json().catch(() => ({}))) as { chatId?: unknown; goalId?: unknown; skillId?: unknown };
		if (typeof body.chatId !== "string" || typeof body.goalId !== "string" || typeof body.skillId !== "string") return Response.json({ error: "chatId, goalId and skillId are required" }, { status: 400 });
		return Response.json({ evidence: studyGoalsService().mapHistorical(body.chatId, body.goalId, body.skillId) });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

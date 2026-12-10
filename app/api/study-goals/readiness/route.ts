import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** GET /api/study-goals/readiness?chatId= — the goal and progress behind one
 *  study chat, for its header meter. Records new practice evidence first. */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	try {
		const chatId = new URL(req.url).searchParams.get("chatId");
		if (!chatId) return Response.json({ error: "chatId is required" }, { status: 400 });
		return Response.json(studyGoalsService().chatReadiness(chatId, serverNow()));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

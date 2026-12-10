import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** GET /api/study-goals/readiness?chatId=&tz= — the goal, progress and
 *  next step behind one study chat, for its header. Records new practice evidence first. */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	try {
		const params = new URL(req.url).searchParams;
		const chatId = params.get("chatId");
		if (!chatId) return Response.json({ error: "chatId is required" }, { status: 400 });
		return Response.json(studyGoalsService().chatReadiness(chatId, serverNow(), params.get("tz") ?? ""));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

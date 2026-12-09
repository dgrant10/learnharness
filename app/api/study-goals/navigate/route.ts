import { isTurnRunning, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export async function POST(req: Request) {
	try {
		const body = await req.json().catch(() => null);
		if (typeof body?.chatId !== "string" || typeof body.tz !== "string") {
			return Response.json({ error: "chatId and tz are required" }, { status: 400 });
		}
		if (isTurnRunning(body.chatId)) return Response.json({ error: "Wait for this turn to finish first." }, { status: 409 });
		return Response.json(studyGoalsService().leaveChat(body.chatId, body.next === true, serverNow(), body.tz));
	} catch (error) {
		return studyGoalsErrorResponse(error);
	}
}

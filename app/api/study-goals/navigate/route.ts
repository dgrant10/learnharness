import { iosErrorResponse, iosScopedResponse, iosLaunch, isTurnRunning, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export async function POST(req: Request) {
	return iosScopedResponse(req, async (remote) => {
		try {
			const body = await req.json().catch(() => null);
			if (typeof body?.chatId !== "string" || typeof body.tz !== "string") {
				return Response.json({ error: "chatId and tz are required" }, { status: 400 });
			}
			// Before any probe or reconciliation of a chat outside the remote scope.
			if (remote && !studyGoalsService().isBlockChat(body.chatId)) return iosErrorResponse(404);
			if (isTurnRunning(body.chatId)) return Response.json({ error: "Wait for this turn to finish first." }, { status: 409 });
			const result = studyGoalsService().leaveChat(body.chatId, body.next === true, serverNow(), body.tz, remote);
			return Response.json(remote ? iosLaunch(result) : result);
		} catch (error) {
			return studyGoalsErrorResponse(error, remote);
		}
	});
}

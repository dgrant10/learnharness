import { iosScopedResponse, iosRehearsal, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export async function POST(req: Request) {
	return iosScopedResponse(req, async (remote) => {
		try {
			const body = await req.json().catch(() => null);
			if (typeof body?.goalId !== "string") return Response.json({ error: "goalId is required" }, { status: 400 });
			const service = studyGoalsService();
			const result = typeof body.id === "string"
				? await service.submitRehearsal(body.goalId, body.id, body.answers, serverNow(), req.signal, typeof body.tz === "string" ? body.tz : undefined)
				: await service.startRehearsal(body.goalId, body.withProblems === true, req.signal);
			return Response.json(remote ? iosRehearsal(result) : result);
		} catch (error) {
			return studyGoalsErrorResponse(error, remote);
		}
	});
}

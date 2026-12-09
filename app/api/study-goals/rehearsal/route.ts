import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export async function POST(req: Request) {
	try {
		const body = await req.json().catch(() => null);
		if (typeof body?.goalId !== "string") return Response.json({ error: "goalId is required" }, { status: 400 });
		const service = studyGoalsService();
		const result = typeof body.id === "string"
			? await service.submitRehearsal(body.goalId, body.id, body.answers, serverNow(), req.signal)
			: await service.startRehearsal(body.goalId, body.withProblems === true, req.signal);
		return Response.json(result);
	} catch (error) {
		return studyGoalsErrorResponse(error);
	}
}

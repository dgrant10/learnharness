import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST {goalId, tz} starts or resumes the Mastery Exam ({anyway: true} before
 *  Ready), {id, answers} submits it, {review: true} returns the last results. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const body = await req.json().catch(() => null);
		if (typeof body?.goalId !== "string") return Response.json({ error: "goalId is required" }, { status: 400 });
		const service = studyGoalsService();
		const tz = typeof body.tz === "string" ? body.tz : "";
		const result = body.review === true ? service.reviewMastery(body.goalId)
			: typeof body.id === "string" ? await service.submitMastery(body.goalId, body.id, body.answers, serverNow(), tz, req.signal)
			: await service.startMastery(body.goalId, body.anyway === true, tz, req.signal);
		return Response.json(result);
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export const dynamic = "force-dynamic";

/** PATCH /api/study-goals/goals/:id {status: "active" | "paused"} — pause or resume. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = (await req.json().catch(() => ({}))) as { status?: unknown };
		if (body.status !== "active" && body.status !== "paused") return Response.json({ error: "status must be active or paused" }, { status: 400 });
		return Response.json({ goal: studyGoalsService().setGoalStatus(id, body.status) });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

/** PUT /api/study-goals/goals/:id — edit the confirmed date and scope. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return Response.json({ goal: studyGoalsService().updateGoal(id, await req.json().catch(() => null)) });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

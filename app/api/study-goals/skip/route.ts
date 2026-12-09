import { iosScopedResponse, serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/skip {goalId, skillId, tz} — snooze to tomorrow. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	return iosScopedResponse(req, async (remote) => {
		try {
			const body = (await req.json().catch(() => ({}))) as { goalId?: unknown; skillId?: unknown; tz?: unknown };
			if (typeof body.goalId !== "string" || typeof body.skillId !== "string") return Response.json({ error: "goalId and skillId are required" }, { status: 400 });
			studyGoalsService().skip(body.goalId, body.skillId, serverNow(), typeof body.tz === "string" ? body.tz : "");
			return Response.json({ ok: true });
		} catch (err) {
			return studyGoalsErrorResponse(err, remote);
		}
	});
}

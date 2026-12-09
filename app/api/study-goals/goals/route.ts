import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** POST /api/study-goals/goals — confirm (or edit, then confirm) a proposal.
 *  Confirming the same proposal twice returns the existing goal. */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	try {
		const result = studyGoalsService().confirm(await req.json().catch(() => null));
		return Response.json(result, { status: result.duplicate ? 200 : 201 });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

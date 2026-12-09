import { studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

export async function PATCH(req: Request) {
	try {
		const body = await req.json().catch(() => null);
		if (typeof body?.id !== "string" || typeof body.excluded !== "boolean") {
			return Response.json({ error: "id and excluded are required" }, { status: 400 });
		}
		return Response.json(studyGoalsService().setSourceExcluded(body.id, body.excluded));
	} catch (error) {
		return studyGoalsErrorResponse(error);
	}
}

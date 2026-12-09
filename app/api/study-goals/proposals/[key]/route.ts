import { studyGoalsService } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/study-goals/proposals/:key — a cached proposal. */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
	const { key } = await params;
	const record = studyGoalsService().readProposal(key);
	return record ? Response.json({ record }) : Response.json({ error: "Unknown proposal" }, { status: 404 });
}

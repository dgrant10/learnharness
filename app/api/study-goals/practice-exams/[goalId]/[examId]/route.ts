import { serverNow, studyGoalsErrorResponse, studyGoalsService } from "@/src/server";

/** One imported practice exam.
 *  GET  ?start=1   the exam without answers, the saved draft and every graded attempt (start=1 starts the clock)
 *  PUT  {answers, flagged, at}   save the attempt in progress
 *  POST {tz, answers?, flagged?} grade it, store the attempt, update the goal's progress
 *  DELETE          abandon the attempt in progress */
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ goalId: string; examId: string }> };

export async function GET(req: Request, { params }: Ctx) {
	const { goalId, examId } = await params;
	try {
		return Response.json(studyGoalsService().practiceExam(goalId, examId, serverNow(), new URL(req.url).searchParams.get("start") === "1"));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

export async function PUT(req: Request, { params }: Ctx) {
	const { goalId, examId } = await params;
	try {
		return Response.json(studyGoalsService().savePracticeDraft(goalId, examId, await req.json().catch(() => null), serverNow()));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

export async function POST(req: Request, { params }: Ctx) {
	const { goalId, examId } = await params;
	try {
		const body = (await req.json().catch(() => null)) as { tz?: unknown } | null;
		return Response.json(studyGoalsService().submitPracticeExam(goalId, examId, body, serverNow(), typeof body?.tz === "string" ? body.tz : ""));
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

export async function DELETE(_req: Request, { params }: Ctx) {
	const { goalId, examId } = await params;
	try {
		studyGoalsService().discardPracticeDraft(goalId, examId);
		return Response.json({ ok: true });
	} catch (err) {
		return studyGoalsErrorResponse(err);
	}
}

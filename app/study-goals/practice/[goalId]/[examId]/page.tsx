import { PracticeExamScreen } from "@/components/study-practice-exam";

export const dynamic = "force-dynamic";

export default async function PracticeExamPage({ params }: { params: Promise<{ goalId: string; examId: string }> }) {
	const { goalId, examId } = await params;
	return <PracticeExamScreen goalId={goalId} examId={examId} />;
}

/**
 * The learner-visible opening message for a launched block (pure).
 *
 * Study Goals never switches agents inside a chat and never changes tutor
 * prompts: a block opens one chat of a fixed kind (teach or practice) and
 * this text is its first learner message, delivered through the ordinary
 * opening-prompt flow. It names the exam, the skill and the time box.
 */
import { isEligibleStudySource } from "./canvas-manifest.ts";
import type { ActivityType, ExamItemType, StudyGoal, StudySkill, StudySource } from "./contracts.ts";

export function studySkillItemType(
	goal: Pick<StudyGoal, "format">,
	skill: Pick<StudySkill, "itemType" | "partLabels">,
): ExamItemType | undefined {
	if (skill.itemType) return skill.itemType;
	const parts = goal.format.parts.filter((part) => skill.partLabels.some((label) => label.toLowerCase() === part.label.toLowerCase()));
	if (parts.some((part) => part.itemType === "multiple-choice")) return "multiple-choice";
	return parts[0]?.itemType ?? (goal.format.parts.length === 1 ? goal.format.parts[0]?.itemType : undefined);
}

export function activityTitle(goal: Pick<StudyGoal, "title">, skill: Pick<StudySkill, "name">, type: ActivityType): string {
	return `${type === "teach" ? "Learn" : "Practice"}: ${skill.name} (${goal.title})`;
}

/** Drops the source quotes, names and locators that a locally launched opening
 *  prompt carries, from its heading up to the closing time line. Without that
 *  line (an edited message), everything after the heading goes. */
export function withoutSourceReferences(text: string): string {
	return text.replace(/\nFrom my course material:\n- "(?:[\s\S]*(?=\nI have about \d+ minutes\.)|[\s\S]*)/, "");
}

export function activityOpeningText(
	goal: Pick<StudyGoal, "title" | "course" | "deadline" | "format">,
	skill: Pick<StudySkill, "name" | "description" | "weight" | "partLabels" | "evidence" | "itemType">,
	type: ActivityType,
	minutes: number,
	sources: ReadonlyArray<Pick<StudySource, "id" | "name" | "excluded">>,
	recheck = false,
	omitSourceReferences = false,
): string {
	const exam = goal.course ? `${goal.title} (${goal.course})` : goal.title;
	const when = goal.deadline ? ` on ${goal.deadline.date}${goal.deadline.time ? ` at ${goal.deadline.time}` : ""}` : "";
	const parts = skill.partLabels.length ? `, in ${skill.partLabels.join(" and ")}` : "";
	const itemType = studySkillItemType(goal, skill);
	const excel = /\bExcel\b/i.test([skill.name, skill.description, ...skill.partLabels].join(" "));
	const practice = itemType === "multiple-choice" ? "multiple-choice questions" : itemType === "problem" ? "worked problems" : "practice problems";
	const lines = [
		type === "teach"
			? `I'm studying for ${exam}${when}. Teach me: ${skill.name}.`
			: `I'm studying for ${exam}${when}. Give me ${practice} on: ${skill.name}.`,
		`It's about ${Math.round(skill.weight)}% of the exam${parts}.`,
	];
	if (itemType === "multiple-choice") lines.push(`Use the cumulative multiple-choice exam format${excel ? ", including the relevant Excel functions" : ""}.`);
	if (itemType === "problem") {
		const context = [skill.name, skill.description, ...skill.partLabels, ...goal.format.parts
			.filter((part) => part.itemType === "problem").flatMap((part) => [part.label, ...part.evidence
				.filter((row) => sources.some((source) => source.id === row.sourceId && isEligibleStudySource(source)))
				.map((row) => row.quote)])].join(" ");
		const chapters = /\bchapters?\s+5\s*(?:and|\/)\s*(?:chapter\s+)?7\b/i.test(context) ? " for Chapters 5 and 7" : "";
		lines.push(`Use the worked-problem exam format${chapters} and ask me to show my work.`);
	}
	if (recheck) lines.push("Start with one fresh question for a short re-check.");
	if (skill.description) lines.push(skill.description);
	const quotes = omitSourceReferences ? [] : skill.evidence.flatMap((e) => {
		const source = sources.find((s) => s.id === e.sourceId && isEligibleStudySource(s));
		return source ? [`- "${e.quote}" (${source.name}${e.locator ? `, ${e.locator}` : ""})`] : [];
	}).slice(0, 2);
	if (quotes.length) lines.push("From my course material:", ...quotes);
	lines.push(type === "practice"
		? `I have about ${minutes} minutes. Use fresh problems I haven't seen.`
		: `I have about ${minutes} minutes.`);
	return lines.join("\n");
}

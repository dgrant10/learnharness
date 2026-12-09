/**
 * The learner-visible opening message for a launched block (pure).
 *
 * Study Goals never switches agents inside a chat and never changes tutor
 * prompts: a block opens one chat of a fixed kind (teach or practice) and
 * this text is its first learner message, delivered through the ordinary
 * opening-prompt flow. It names the exam, the skill and the time box.
 */
import type { ActivityType, StudyGoal, StudySkill, StudySource } from "./contracts.ts";

export function activityTitle(goal: Pick<StudyGoal, "title">, skill: Pick<StudySkill, "name">, type: ActivityType): string {
	return `${type === "teach" ? "Learn" : "Practice"}: ${skill.name} (${goal.title})`;
}

export function activityOpeningText(
	goal: Pick<StudyGoal, "title" | "course" | "deadline">,
	skill: Pick<StudySkill, "name" | "description" | "weight" | "partLabels" | "evidence">,
	type: ActivityType,
	minutes: number,
	sources: ReadonlyArray<Pick<StudySource, "id" | "name">>,
): string {
	const exam = goal.course ? `${goal.title} (${goal.course})` : goal.title;
	const when = goal.deadline ? ` on ${goal.deadline.date}${goal.deadline.time ? ` at ${goal.deadline.time}` : ""}` : "";
	const parts = skill.partLabels.length ? `, in ${skill.partLabels.join(" and ")}` : "";
	const lines = [
		type === "teach"
			? `I'm studying for ${exam}${when}. Teach me: ${skill.name}.`
			: `I'm studying for ${exam}${when}. Give me practice problems on: ${skill.name}.`,
		`It's about ${Math.round(skill.weight)}% of the exam${parts}.`,
	];
	if (skill.description) lines.push(skill.description);
	const quotes = skill.evidence.slice(0, 2).map((e) => {
		const name = sources.find((s) => s.id === e.sourceId)?.name ?? "my notes";
		return `- "${e.quote}" (${name}${e.locator ? `, ${e.locator}` : ""})`;
	});
	if (quotes.length) lines.push("From my course material:", ...quotes);
	lines.push(type === "practice"
		? `I have about ${minutes} minutes. Use fresh problems I haven't seen.`
		: `I have about ${minutes} minutes.`);
	return lines.join("\n");
}

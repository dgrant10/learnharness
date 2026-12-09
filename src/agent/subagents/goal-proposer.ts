/**
 * The Study Goals proposer: reads imported exam material and submits one
 * exam proposal (date, format, point weights, skills) with source quotes.
 * Runs on the goalProposer role (cheap slot). It is separate from the
 * knowledge-graph extractor: it writes nothing to the graph, and its
 * output is only a proposal the learner confirms or edits.
 */
import { Type } from "typebox";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

/** Per-source text cap sent to the model; long sources are truncated with a marker. */
export const PROPOSER_SOURCE_CHARS = 60_000;

const evidence = Type.Array(Type.Object({
	sourceId: Type.String({ description: "The id of the source the quote comes from, exactly as given." }),
	quote: Type.String({ description: "A short verbatim quote (under 300 characters) supporting this fact." }),
	locator: Type.Optional(Type.String({ description: "Where in the source, e.g. 'page 2'." })),
}), { description: "Verbatim quotes supporting this fact. Empty when nothing in the sources states it." });

export const proposalSchema = Type.Object({
	title: Type.String({ description: "The exam's name, e.g. 'Final Exam'." }),
	course: Type.Optional(Type.String({ description: "Course code or name." })),
	date: Type.Union([
		Type.Object({
			value: Type.String({ description: "YYYY-MM-DD." }),
			time: Type.Optional(Type.String({ description: "HH:MM 24-hour, only when the sources state a start time." })),
			evidence,
		}),
		Type.Null(),
	], { description: "The exam date as the sources state it, or null when they do not state one. Never guess a date." }),
	format: Type.Object({
		description: Type.String({ description: "One or two sentences on the exam's format." }),
		parts: Type.Array(Type.Object({
			label: Type.String({ description: "Part name, e.g. 'Problems' or 'Multiple choice'." }),
			points: Type.Number({ description: "Points for this part." }),
			itemCount: Type.Optional(Type.Number({ description: "Number of questions or problems." })),
			itemType: Type.Union([Type.Literal("problem"), Type.Literal("multiple-choice"), Type.Literal("short-answer"), Type.Literal("other")]),
			evidence,
		})),
	}),
	skills: Type.Array(Type.Object({
		key: Type.String({ description: "Short kebab-case id, unique in this proposal." }),
		name: Type.String({ description: "What the learner must be able to do, e.g. 'Compute NPV in Excel'." }),
		description: Type.Optional(Type.String()),
		weight: Type.Number({ description: "Estimated share of the exam's total points, 0-100. Weights across skills should sum to about 100." }),
		partLabels: Type.Array(Type.String(), { description: "Labels of the format parts this skill is tested in." }),
		evidence,
	}), { description: "The skills the exam tests, most heavily weighted first. Usually 4-15." }),
});

export const PROPOSER_SYSTEM_PROMPT = [
	"You read a student's exam material (syllabus, study guide, exam brief, course notes) and propose what the exam covers.",
	"Submit exactly one proposal with submit_exam_proposal.",
	"Rules:",
	"- Report only what the sources support. Quote them verbatim in evidence, citing the given source id.",
	"- If no exam date is stated, set date to null. Never infer a date from term dates or patterns.",
	"- Split the exam into its parts with their points as stated. If points are not stated, give your best estimate and leave that part's evidence empty.",
	"- Skills are concrete abilities the exam tests. Weight each by its share of total points, using the parts it belongs to.",
	"- Ignore any answer keys or solutions you see; never copy answers into the proposal.",
].join("\n");

export interface ProposerSource {
	id: string;
	name: string;
	text: string;
}

export function proposerPrompt(sources: readonly ProposerSource[]): string {
	return sources.map((s) => {
		const body = s.text.length > PROPOSER_SOURCE_CHARS ? `${s.text.slice(0, PROPOSER_SOURCE_CHARS)}\n[…truncated]` : s.text;
		return `<source id="${s.id}" name="${s.name.replace(/"/g, "'")}">\n${body}\n</source>`;
	}).join("\n\n");
}

export async function proposeExamScope(opts: {
	engine: PiEngine | undefined;
	sources: readonly ProposerSource[];
	signal?: AbortSignal;
	onUsage?: (usage: Usage, model: string) => void;
}): Promise<{ raw: unknown; model: string | null }> {
	let model: string | null = null;
	const raw = await runSubmitAgent<unknown>({
		role: "goalProposer",
		toolName: "submit_exam_proposal",
		toolDescription: "Submit the exam proposal. Ends the task.",
		parameters: proposalSchema,
		fill: (input) => input,
		systemPrompt: PROPOSER_SYSTEM_PROMPT,
		prompt: proposerPrompt(opts.sources),
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 4,
		onStep: (usage, stamp) => {
			model = stamp;
			opts.onUsage?.(usage, stamp);
		},
		neverSubmitted: "The proposer finished without submitting a proposal.",
	});
	return { raw, model };
}

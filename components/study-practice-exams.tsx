"use client";

/** Imported practice exams (*.exam.json) on the Study Goals screen: the import
 *  button, and each goal's list of exams with Start / Resume / Retake and history. */
import { useRef, useState } from "react";
import Link from "next/link";
import { FileUpIcon } from "lucide-react";
import type { PracticeExamSummary } from "@/src/core";
import { Button } from "@/components/ui/button";

interface ImportRow { name: string; goalTitle?: string; replaced?: boolean; exam?: { title: string }; error?: string }

export function ImportPracticeExamButton({ onDone }: { onDone: (message: { ok: string[]; errors: string[] }) => Promise<void> | void }) {
	const input = useRef<HTMLInputElement>(null);
	const [busy, setBusy] = useState(false);
	async function pick(files: FileList | null) {
		if (!files?.length) return;
		setBusy(true);
		try {
			const form = new FormData();
			for (const file of files) form.append("files", file);
			const response = await fetch("/api/study-goals/practice-exams/import", { method: "POST", body: form });
			const body = (await response.json().catch(() => null)) as { results?: ImportRow[]; error?: string } | null;
			if (!response.ok || !body?.results) throw new Error(body?.error ?? `Import failed (${response.status})`);
			await onDone({
				ok: body.results.filter((r) => !r.error).map((r) => `${r.replaced ? "Updated" : "Imported"} “${r.exam?.title ?? r.name}” into ${r.goalTitle}.`),
				errors: body.results.filter((r) => r.error).map((r) => `${r.name}: ${r.error}`),
			});
		} catch (err) {
			await onDone({ ok: [], errors: [err instanceof Error ? err.message : String(err)] });
		} finally {
			setBusy(false);
			if (input.current) input.current.value = "";
		}
	}
	return (
		<>
			<input ref={input} type="file" accept=".json,application/json" multiple hidden data-testid="study-import-practice-input" onChange={(event) => void pick(event.target.files)} />
			<Button variant="ghost" size="sm" disabled={busy} onClick={() => input.current?.click()} data-testid="study-import-practice">
				<FileUpIcon className="size-4" /> {busy ? "Importing…" : "Import practice exam"}
			</Button>
		</>
	);
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const pct = (earned: number, total: number) => (total > 0 ? Math.round((earned / total) * 100) : 0);

export function PracticeExamsPanel({ goalId, exams }: { goalId: string; exams: PracticeExamSummary[] }) {
	if (exams.length === 0) return null;
	const href = (id: string, query = "") => `/study-goals/practice/${encodeURIComponent(goalId)}/${encodeURIComponent(id)}${query}`;
	return (
		<section aria-label="Practice exams from file" className="mt-4 rounded-lg border p-3" data-testid="study-practice-files">
			<h3 className="text-sm font-medium">Practice exams from file</h3>
			<ul className="mt-2 space-y-3">
				{exams.map((exam) => {
					const last = exam.attempts.at(-1);
					return (
						<li key={exam.id} className="text-sm" data-testid="study-practice-file">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
								<span className="min-w-0 flex-1 font-medium">{exam.title}</span>
								<Button asChild size="sm" variant={exam.inProgress || !last ? "default" : "outline"}>
									<Link href={href(exam.id)} data-testid="study-practice-start">{exam.inProgress ? "Resume" : last ? "Retake" : "Start"}</Link>
								</Button>
							</div>
							<p className="text-xs text-muted-foreground">
								{exam.items} questions · {exam.totalPoints} pts{exam.timeLimitMinutes ? ` · ${exam.timeLimitMinutes} min` : ""}
								{last ? ` · latest ${Math.round(last.earned * 10) / 10}/${last.total} (${pct(last.earned, last.total)}%)` : " · not taken yet"}
							</p>
							{exam.attempts.length > 0 && (
								<details className="mt-1 text-xs">
									<summary className="cursor-pointer text-muted-foreground">History ({exam.attempts.length})</summary>
									<ul className="mt-1 space-y-0.5">
										{[...exam.attempts].reverse().map((a) => (
											<li key={a.id}>
												<Link className="underline underline-offset-2" href={href(exam.id, `?attempt=${encodeURIComponent(a.id)}`)}>
													{when(a.submittedAt)} · {Math.round(a.earned * 10) / 10}/{a.total} ({pct(a.earned, a.total)}%)
												</Link>
											</li>
										))}
									</ul>
								</details>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}

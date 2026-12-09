"use client";

import { useState } from "react";
import { useServerEvent, useServerResync } from "./server-events";

export function StoreDamageBanner() {
	const [files, setFiles] = useState<string[]>([]);
	const [resettable, setResettable] = useState<string[]>([]);
	function apply(data: { files: string[]; resettable?: string[] }) {
		setFiles(data.files);
		setResettable(data.resettable ?? []);
	}
	function refresh() {
		void fetch("/api/store-damage").then(async response => {
			if (response.ok) apply(await response.json());
		}).catch(console.error);
	}
	function reset(file: string) {
		void fetch("/api/store-damage", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "reset", file }),
		}).then(async response => {
			if (response.ok) apply(await response.json());
		}).catch(console.error);
	}
	useServerEvent("store-damage", refresh);
	useServerResync(refresh);
	if (!files.length) return null;
	return (
		<div role="alert" className="fixed inset-x-4 bottom-4 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-lg border border-destructive/40 bg-background px-4 py-3 text-sm shadow-lg">
			<p>LearnHarness set aside damaged data and restored a backup where one existed. The damaged copies are kept beside these files:</p>
			<ul className="list-disc pl-5">
				{files.map(file => <li key={file} className="break-all">{file}</li>)}
			</ul>
			<p className="mt-1 text-muted-foreground">Damaged copies are never edited. A copy of a shared file may still hold content you deleted; remove it once you have checked it.</p>
			{resettable.map(file => (
				<div key={file} className="mt-2 flex items-center gap-2">
					<span className="break-all">{file} has no backup and is unavailable.</span>
					<button type="button" className="rounded border px-2 py-0.5" onClick={() => reset(file)}>Reset to defaults</button>
				</div>
			))}
		</div>
	);
}

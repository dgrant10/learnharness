"use client";

import { useState } from "react";
import { useServerEvent, useServerResync } from "./server-events";

export function StoreDamageBanner() {
	const [files, setFiles] = useState<string[]>([]);
	function refresh() {
		void fetch("/api/store-damage").then(async response => {
			if (response.ok) setFiles((await response.json()).files);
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
		</div>
	);
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "@/components/opening-prompt";

export function StudyBlockNavigation({ chatId }: { chatId: string }) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	async function navigate(next: boolean) {
		setBusy(true);
		setError(undefined);
		try {
			const response = await fetch("/api/study-goals/navigate", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ chatId, next, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? "Could not leave this block.");
			if (!result) {
				router.push("/study-goals");
				return;
			}
			if (result.needsOpening && !stashOpeningPrompt(result.chatId, result.openingText)) throw new Error(OPENING_PROMPT_FAILURE);
			router.push(`/chat/${result.chatId}`);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : String(failure));
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="relative flex items-center">
			<Button variant="ghost" size="sm" disabled={busy} onClick={() => void navigate(false)}>Back to Today</Button>
			<Button variant="outline" size="sm" disabled={busy} onClick={() => void navigate(true)}>Next block</Button>
			{error && <p role="alert" className="absolute right-0 top-full z-20 mt-1 w-56 rounded-md border bg-popover p-2 text-xs text-destructive">{error}</p>}
		</div>
	);
}

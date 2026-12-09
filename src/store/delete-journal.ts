/**
 * Delete journal for multi-file chat deletes of Study Goals-linked chats.
 *
 * A delete touches graph ledgers, jobs and the chat record. The journal entry
 * (`<STUDY_GOALS_DIR>/delete-journal/<chatId>.json`) is written before the
 * first step and removed after the last, so a crash in between leaves the
 * entry behind and the next start finishes the delete (roll forward only:
 * evidence was already captured before the journal began).
 */
import fs from "node:fs";
import path from "node:path";
import { STUDY_GOALS_DIR } from "../../config.ts";
import type { ChatDeleteMode } from "../core/graph-deletion.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export interface DeleteJournalEntry {
	chatId: string;
	/** null = graph traces were already removed by the caller (source deletion). */
	mode: ChatDeleteMode | null;
	startedAt: string;
}

const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const journalDir = (dir: string) => path.join(/* turbopackIgnore: true */ dir, "delete-journal");

export function beginDeleteJournal(chatId: string, mode: ChatDeleteMode | null, dir: string = STUDY_GOALS_DIR): void {
	if (!SAFE_ID.test(chatId)) return;
	const entry: DeleteJournalEntry = { chatId, mode, startedAt: new Date().toISOString() };
	fs.mkdirSync(journalDir(dir), { recursive: true });
	writeFileAtomicSync(path.join(journalDir(dir), `${chatId}.json`), `${JSON.stringify(entry)}\n`);
}

export function completeDeleteJournal(chatId: string, dir: string = STUDY_GOALS_DIR): void {
	if (!SAFE_ID.test(chatId)) return;
	try {
		fs.unlinkSync(path.join(journalDir(dir), `${chatId}.json`));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

export function pendingDeleteJournal(dir: string = STUDY_GOALS_DIR): DeleteJournalEntry[] {
	let names: string[];
	try {
		names = fs.readdirSync(journalDir(dir));
	} catch {
		return [];
	}
	const out: DeleteJournalEntry[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		try {
			const raw = JSON.parse(fs.readFileSync(path.join(journalDir(dir), name), "utf-8")) as Partial<DeleteJournalEntry>;
			if (typeof raw.chatId !== "string" || !SAFE_ID.test(raw.chatId)) continue;
			const mode = raw.mode === "preserve-graph" || raw.mode === "delete-nodes" ? raw.mode : null;
			out.push({ chatId: raw.chatId, mode, startedAt: String(raw.startedAt ?? "") });
		} catch {
			// A torn entry cannot name its chat; leave it for inspection.
		}
	}
	return out;
}

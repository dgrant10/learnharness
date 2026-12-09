import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { emit } from "../core/events.ts";
import { syncParentDirectory, writeFileAtomicSync } from "./atomic-write.ts";

const QUARANTINE = ".corrupt-";
const RECOVERY_NAME = /\.corrupt-\d{17}-[\da-f-]{36}$/;
const DAILY = /^\d{4}-\d{2}-\d{2}$/;

export class StoredDataCorruptError extends Error {
	constructor(file: string) {
		super(`Damaged store ${path.basename(file)} has no usable backup. The damaged data was preserved.`);
		this.name = "StoredDataCorruptError";
	}
}

function readText(file: string): string | undefined {
	try { return fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || fs.lstatSync(file, { throwIfNoEntry: false })) throw error;
	}
}

function namesIn(dir: string): string[] {
	try { return fs.readdirSync(dir); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

export function damagedStoreNames(dir: string): string[] {
	return namesIn(dir).filter(name => RECOVERY_NAME.test(name)).map(name => name.replace(RECOVERY_NAME, ""));
}

function backupDir(file: string): string {
	return path.join(/* turbopackIgnore: true */ path.dirname(file), ".backups", path.basename(file));
}

export function parseJsonLines(text: string): unknown[] {
	return text.split("\n").filter(line => line.trim().length > 0).map(line => JSON.parse(line));
}

function restore<T>(file: string, quarantine: string, parse: (text: string) => T): { value: T; text: string } {
	const dir = backupDir(file);
	const backups = namesIn(dir)
		.filter(name => DAILY.test(name) || name.startsWith("before-"))
		.map(name => ({ name, date: name.replace(/^before-/, "").slice(0, 10), modified: fs.statSync(path.join(dir, name)).mtimeMs }))
		.sort((a, b) => b.date.localeCompare(a.date) || b.modified - a.modified);
	for (const { name } of backups) {
		const text = readText(path.join(dir, name));
		if (text === undefined) continue;
		let value: T;
		try { value = parse(text); }
		catch (error) {
			if (error instanceof SyntaxError) continue;
			throw error;
		}
		writeFileAtomicSync(file, text, { mode: 0o600 });
		writeFileAtomicSync(quarantine + ".restored", "", { mode: 0o600 });
		console.warn(`[store] restored ${file} from ${name}`);
		return { value, text };
	}
	throw new StoredDataCorruptError(file);
}

/** Missing files with quarantine evidence stay unavailable until recovery. */
export function readStoredFile<T>(file: string, parse: (text: string) => T): { value: T; text: string } | undefined {
	const text = readText(file);
	if (text === undefined) {
		const dir = path.dirname(file);
		const names = namesIn(dir);
		const latest = names.filter(name => name.startsWith(path.basename(file) + QUARANTINE) && RECOVERY_NAME.test(name)).sort().at(-1);
		return latest && !names.includes(latest + ".restored") ? restore(file, path.join(dir, latest), parse) : undefined;
	}
	try { return { value: parse(text), text }; }
	catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		const timestamp = new Date().toISOString().replace(/\D/g, "");
		const quarantine = `${file}${QUARANTINE}${timestamp}-${randomUUID()}`;
		fs.renameSync(file, quarantine);
		console.error(`[store] preserved damaged file ${file} at ${quarantine}`);
		emit("store-damage", {});
		syncParentDirectory(file);
		return restore(file, quarantine, parse);
	}
}

export function readStoredJson(file: string): unknown {
	return readStoredFile(file, JSON.parse)?.value;
}

/** Protect the last complete version before a mutation. A separate snapshot
 * for each format upgrade survives daily pruning. */
export function backupStoredFile(file: string, text: string, beforeVersion?: number): void {
	const date = new Date().toISOString().slice(0, 10);
	const dir = backupDir(file);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (beforeVersion !== undefined) {
		const upgrade = path.join(dir, `before-${date}-v${beforeVersion}`);
		if (!fs.existsSync(upgrade)) writeFileAtomicSync(upgrade, text, { mode: 0o600 });
	}
	const daily = path.join(dir, date);
	if (readText(daily) !== text) writeFileAtomicSync(daily, text, { mode: 0o600 });
	for (const old of namesIn(dir).filter(name => DAILY.test(name)).sort().reverse().slice(5)) {
		fs.rmSync(path.join(dir, old), { force: true });
	}
}

export function prepareStoredWrite(file: string, parse: (text: string) => unknown = JSON.parse): void {
	const previous = readStoredFile(file, parse);
	if (previous) backupStoredFile(file, previous.text);
}

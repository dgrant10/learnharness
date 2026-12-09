import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { emit } from "../core/events.ts";
import { syncParentDirectory, writeFileAtomicSync } from "./atomic-write.ts";

const QUARANTINE = ".corrupt-";
const RECOVERY_NAME = /\.corrupt-\d{17}-[\da-f-]{36}$/;
const QUARANTINE_ARTIFACT = /\.corrupt-\d{17}-[\da-f-]{36}(\.restored)?$/;
const DAILY = /^\d{4}-\d{2}-\d{2}$/;
/** The last good version seen before a write. Overwritten by each write; the
 *  dated copies below it are first-of-day and are never replaced. */
const LATEST = "latest";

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

/** Backups that parse, newest first. */
function* validBackups<T>(file: string, parse: (text: string) => T): Generator<{ name: string; value: T; text: string }> {
	const dir = backupDir(file);
	const names = namesIn(dir);
	const dated = names
		.filter(name => DAILY.test(name) || name.startsWith("before-"))
		.map(name => ({ name, date: name.replace(/^before-/, "").slice(0, 10), modified: fs.statSync(path.join(dir, name)).mtimeMs }))
		.sort((a, b) => b.date.localeCompare(a.date) || b.modified - a.modified);
	const backups = [...(names.includes(LATEST) ? [{ name: LATEST }] : []), ...dated];
	for (const { name } of backups) {
		const text = readText(path.join(dir, name));
		if (text === undefined) continue;
		let value: T;
		try { value = parse(text); }
		catch (error) {
			if (error instanceof SyntaxError) continue;
			throw error;
		}
		yield { name, value, text };
	}
}

function restore<T>(file: string, quarantine: string, parse: (text: string) => T): { value: T; text: string } {
	for (const { name, value, text } of validBackups(file, parse)) {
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

function defaultParse(file: string): (text: string) => unknown {
	return file.endsWith(".jsonl") ? parseJsonLines : JSON.parse;
}

/** Protect the last complete version before a mutation. Never call it with
 *  text that was read back after a write: back up what was good BEFORE.
 *  - `latest` always holds the newest parseable pre-write text.
 *  - `<date>` keeps the first parseable text of the day and is never replaced
 *    by a later version, so one bad write cannot erase the day's good copy.
 *  - A separate snapshot for each format upgrade survives daily pruning.
 *  Text that fails to parse is never stored (a good backup is never replaced). */
export function backupStoredFile(file: string, text: string, beforeVersion?: number, parse: (text: string) => unknown = defaultParse(file)): void {
	try { parse(text); }
	catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		console.warn(`[store] not backing up ${file}: its current text does not parse`);
		return;
	}
	const date = new Date().toISOString().slice(0, 10);
	const dir = backupDir(file);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (beforeVersion !== undefined) {
		const upgrade = path.join(dir, `before-${date}-v${beforeVersion}`);
		if (!fs.existsSync(upgrade)) writeFileAtomicSync(upgrade, text, { mode: 0o600 });
	}
	const daily = path.join(dir, date);
	if (!parses(readText(daily), parse)) writeFileAtomicSync(daily, text, { mode: 0o600 });
	const latest = path.join(dir, LATEST);
	if (readText(latest) !== text) writeFileAtomicSync(latest, text, { mode: 0o600 });
	for (const old of namesIn(dir).filter(name => DAILY.test(name)).sort().reverse().slice(5)) {
		fs.rmSync(path.join(dir, old), { force: true });
	}
}

function parses(text: string | undefined, parse: (text: string) => unknown): boolean {
	if (text === undefined) return false;
	try { parse(text); return true; }
	catch (error) {
		if (error instanceof SyntaxError) return false;
		throw error;
	}
}

/** Make a delete real: remove every backup and quarantined copy of `file`.
 *  Call it after the delete lands (and after any rewrite that removes content
 *  from an aggregate file), or the deleted bytes outlive the delete. */
export function purgeStoredCopies(file: string, options: { keepDamaged?: boolean } = {}): void {
	fs.rmSync(backupDir(file), { recursive: true, force: true });
	try { fs.rmdirSync(path.dirname(backupDir(file))); } catch { /* other stores still have backups here */ }
	if (options.keepDamaged) return;
	const dir = path.dirname(file);
	const prefix = path.basename(file) + QUARANTINE;
	for (const name of namesIn(dir)) {
		if (name.startsWith(prefix) && QUARANTINE_ARTIFACT.test(name)) fs.rmSync(path.join(dir, name), { force: true });
	}
}

/** After a rewrite that removed content from an aggregate file: drop every old
 *  backup, then seed one from the new, already-clean text. Damaged copies are
 *  kept: they are unparseable, may hold the only copy of newer data from
 *  unrelated records, and cannot be scrubbed reliably. The banner says so. */
export function replaceStoredCopies(file: string, cleanText: string): void {
	purgeStoredCopies(file, { keepDamaged: true });
	backupStoredFile(file, cleanText);
}

/** Pure caches (positions, a defaulted preference) read as undefined instead
 *  of throwing when damaged with no backup. The damaged file is still
 *  preserved and the banner still names it. */
export function readDerivedJson(file: string): unknown {
	try { return readStoredJson(file); }
	catch (error) {
		if (error instanceof StoredDataCorruptError) return undefined;
		throw error;
	}
}

/** Back up the last good text before a write. `versionOf` names a format
 *  version when the stored value is older than the build, for a `before-` copy.
 *  `derived` files may be rewritten from scratch when damaged with no backup. */
export function prepareStoredWrite(file: string, parse: (text: string) => unknown = defaultParse(file), options: { versionOf?: (value: unknown) => number | undefined; derived?: boolean; bestEffort?: boolean } = {}): void {
	let previous: { value: unknown; text: string } | undefined;
	try { previous = readStoredFile(file, parse); }
	catch (error) {
		if (options.derived && error instanceof StoredDataCorruptError) return;
		throw error;
	}
	if (!previous) return;
	try { backupStoredFile(file, previous.text, options.versionOf?.(previous.value), parse); }
	catch (error) {
		// Frequent progress writes (jobs) must not fail because a backup file is held open.
		if (!options.bestEffort) throw error;
		console.error(`[store] could not back up ${file} before writing:`, error);
	}
}

/** True when `file` is missing, its newest damaged copy was never recovered,
 *  and no valid backup exists: every read throws StoredDataCorruptError until
 *  someone resets it. With a valid backup the next read restores it instead
 *  (for example after a stop between quarantine and restore). */
export function hasUnrecoveredDamage(file: string, parse: (text: string) => unknown = JSON.parse): boolean {
	return unrecoveredQuarantine(file) !== undefined && validBackups(file, parse).next().done === true;
}

function unrecoveredQuarantine(file: string): string | undefined {
	if (fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
	const dir = path.dirname(file);
	const names = namesIn(dir);
	const latest = names.filter(name => name.startsWith(path.basename(file) + QUARANTINE) && RECOVERY_NAME.test(name)).sort().at(-1);
	return latest && !names.includes(latest + ".restored") ? path.join(dir, latest) : undefined;
}

/** The owner chose to start over. A valid backup is restored first, so a reset
 *  never discards recoverable data. Only when none restores is the damage
 *  marked handled, so the missing file reads as absent (defaults). The damaged
 *  copy is kept untouched. Returns what happened, or undefined when there was
 *  nothing unrecovered. */
export function resetDamagedStore(file: string, parse: (text: string) => unknown = JSON.parse): "restored" | "reset" | undefined {
	const quarantine = unrecoveredQuarantine(file);
	if (!quarantine) return undefined;
	try {
		restore(file, quarantine, parse);
		return "restored";
	} catch (error) {
		if (!(error instanceof StoredDataCorruptError)) throw error;
	}
	writeFileAtomicSync(quarantine + ".restored", "", { mode: 0o600 });
	console.warn(`[store] reset ${file} to defaults at the owner's request; kept ${quarantine}`);
	return "reset";
}

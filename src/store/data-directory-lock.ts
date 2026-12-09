import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// The kernel releases SQLite's file lock when the owner exits, including
// after a crash. Keep the handle across Next module reloads and leave the
// file in place so contenders always lock the same inode.
const key = Symbol.for("learnharness.dataDirectoryLock");
const state = globalThis as typeof globalThis & { [key]?: Map<string, DatabaseSync> };

export function lockDataDirectory(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
	const root = fs.realpathSync(dir);
	const locks = state[key] ??= new Map();
	if (locks.has(root)) return;
	const file = path.join(/* turbopackIgnore: true */ root, ".server.lock");
	const lock = new DatabaseSync(file);
	try {
		lock.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE");
		locks.set(root, lock);
	} catch (error) {
		lock.close();
		if ((error as { errcode?: number }).errcode === 5) {
			throw new Error(`LearnHarness cannot start: another server owns the data directory ${root}. Use a different LH_DATA_DIR or stop that server.`, { cause: error });
		}
		throw error;
	}
}

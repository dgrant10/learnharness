import path from "node:path";
import { PATHS, SETTINGS_FILE } from "../../config.ts";
import { emit } from "../core/events.ts";
import { damagedStoreNames, hasUnrecoveredDamage, resetDamagedStore } from "../store/stored-data.ts";

export function listDamagedStores(): string[] {
	const files = [];
	for (const subdir of ["", "chats", "graph", "jobs", "study-goals", "study-goals/proposals", "study-goals/rehearsals"]) {
		const dir = path.join(/* turbopackIgnore: true */ PATHS.data, subdir);
		for (const name of damagedStoreNames(dir)) files.push(subdir ? subdir + "/" + name : name);
	}
	return [...new Set(files)].sort();
}

/** Files the owner may reset to defaults: only settings.json, and only while
 *  it is damaged with no backup to restore. */
export function listResettableStores(): string[] {
	return hasUnrecoveredDamage(SETTINGS_FILE) ? ["settings.json"] : [];
}

export function resetDamagedStoreToDefaults(name: string): boolean {
	if (name !== "settings.json" || !resetDamagedStore(SETTINGS_FILE)) return false;
	emit("store-damage", {});
	return true;
}

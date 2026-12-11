import path from "node:path";
import { PATHS, SETTINGS_FILE } from "../../config.ts";
import { emit } from "../core/events.ts";
import { damagedStoreNames, hasUnrecoveredDamage, resetDamagedStore } from "../store/stored-data.ts";

export function listDamagedStores(): string[] {
	const files = [];
	for (const subdir of ["", "chats", "graph", "jobs", "study-goals", "study-goals/proposals", "study-goals/rehearsals", "study-goals/mastery"]) {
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

/** Restores a valid backup when there is one; otherwise resets to defaults. */
export function resetDamagedStoreToDefaults(name: string): "restored" | "reset" | undefined {
	if (name !== "settings.json") return undefined;
	const outcome = resetDamagedStore(SETTINGS_FILE);
	if (outcome) emit("store-damage", {});
	return outcome;
}

import path from "node:path";
import { PATHS } from "../../config.ts";
import { damagedStoreNames } from "../store/stored-data.ts";

export function listDamagedStores(): string[] {
	const files = [];
	for (const subdir of ["", "chats", "graph", "jobs", "study-goals", "study-goals/proposals", "study-goals/rehearsals"]) {
		const dir = path.join(/* turbopackIgnore: true */ PATHS.data, subdir);
		for (const name of damagedStoreNames(dir)) files.push(subdir ? subdir + "/" + name : name);
	}
	return [...new Set(files)].sort();
}

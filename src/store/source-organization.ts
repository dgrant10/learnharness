import fs from "node:fs";
import path from "node:path";
import { SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { prepareStoredWrite, readStoredJson } from "./stored-data.ts";

export const sourceOrganizationStore: SourceOrganizationStore = {
	read() {
		assertGraphFormat();
		const raw = readStoredJson(SOURCE_ORGANIZATION_FILE);
		return raw === undefined ? emptySourceOrganization() : parseSourceOrganization(raw);
	},
	write(state) {
		assertGraphFormat();
		const valid = parseSourceOrganization(state);
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		ensureGraphFormat();
		prepareStoredWrite(SOURCE_ORGANIZATION_FILE);
		writeFileAtomicSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(valid, null, "\t") + "\n");
		removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
		emit("sources-changed", {});
	},
};

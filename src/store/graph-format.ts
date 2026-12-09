/**
 * The graph-family FORMAT STAMP (schema-versioning wave, owner 2026-10-10):
 * data/graph/format.json — one sidecar versioning the whole graph dir
 * family (the four JSONL ledgers, sources.json, render-settings.json).
 * JSONL ledgers can't carry inline stamps without per-line bloat, and the
 * JSON files share the family's fate, so the stamp lives beside them.
 * positions.json is rebuildable (owner ruling): damage reads as "no layout".
 *
 * Damage policy (see docs/handoff/damaged-store-recovery.md):
 *  - ledgers, sources.json, source-organization.json: quarantine, restore the
 *    newest good backup, otherwise throw StoredDataCorruptError.
 *  - format.json: backed up when stamped; damaged with no backup = unstamped.
 *  - positions.json, render-settings.json: derived/preference files; damage
 *    with no backup reads as the default and the next write replaces it.
 *
 * The contract:
 *  - LAZY v1: NO sidecar = v1 (the pre-stamp world stays valid forever);
 *    the first graph-family WRITE creates it. Reads never write.
 *  - Honest refusal (owner: refuse-honestly ruling): a sidecar stamped
 *    NEWER than this build (the downgrade scenario — user reverted the
 *    app) makes graph-family reads THROW. Read-modify-write stores must
 *    never rewrite what they don't understand; a ledger store must never
 *    silently skip lines it can't interpret as current-format data.
 *
 * Version constants: contracts/graph.ts CURRENT_GRAPH_FORMAT_VERSION.
 */

import fs from "node:fs";
import path from "node:path";
import { GRAPH_FORMAT_FILE, LEDGER_FILES, POSITIONS_FILE, RENDER_SETTINGS_FILE, SOURCES_FILE, SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { CURRENT_GRAPH_FORMAT_VERSION } from "../core/contracts/graph.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { StoredDataCorruptError, backupStoredFile, parseJsonLines, readDerivedJson, readStoredFile } from "./stored-data.ts";

const DERIVED_FILES = new Set([POSITIONS_FILE, RENDER_SETTINGS_FILE, GRAPH_FORMAT_FILE]);

function stampedVersion(): number | null {
	// A stamp that is damaged with no backup reads as unstamped (the lazy v1 rule); the damaged copy is preserved.
	const parsed = readDerivedJson(GRAPH_FORMAT_FILE) as { version?: unknown } | undefined;
	return typeof parsed?.version === "number" && Number.isInteger(parsed.version) ? parsed.version : null;
}

/** READ-SIDE GUARD: throws when the data dir was written by a NEWER build.
 *  Called by every graph-family read — never writes (the golden fixtures
 *  pin reads as byte-identical). */
export function assertGraphFormat(): void {
	requireSupportedVersion(stampedVersion());
}

function requireSupportedVersion(v: number | null): void {
	if (v !== null && v > CURRENT_GRAPH_FORMAT_VERSION) {
		throw new Error(
			`Graph data is stamped with format version ${v}, but this build understands only ${CURRENT_GRAPH_FORMAT_VERSION}. ` +
				"The app is older than its data — upgrade the app before touching the knowledge map.",
		);
	}
}

/** WRITE-SIDE STAMP: creates the sidecar on the first graph-family write
 *  (lazy); afterwards a no-op existence-wise. Callers keep their own mkdir. */
export function ensureGraphFormat(): void {
	const version = stampedVersion();
	requireSupportedVersion(version);
	if (version === CURRENT_GRAPH_FORMAT_VERSION) return;
	for (const file of [...Object.values(LEDGER_FILES), SOURCES_FILE, SOURCE_ORGANIZATION_FILE, RENDER_SETTINGS_FILE, POSITIONS_FILE, GRAPH_FORMAT_FILE]) {
		try {
			const stored = readStoredFile(file, file.endsWith(".jsonl") ? parseJsonLines : JSON.parse);
			if (stored) backupStoredFile(file, stored.text, version ?? 1);
		} catch (error) {
			if (!(error instanceof StoredDataCorruptError) || !DERIVED_FILES.has(file)) throw error;
		}
	}
	fs.mkdirSync(path.dirname(GRAPH_FORMAT_FILE), { recursive: true });
	const stamp = JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION }, null, "\t") + "\n";
	writeFileAtomicSync(GRAPH_FORMAT_FILE, stamp, { allowInPlaceFallback: true });
	backupStoredFile(GRAPH_FORMAT_FILE, stamp); // a stamped graph always has a stamp backup
}

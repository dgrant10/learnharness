import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-damage-followup-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { SETTINGS_FILE, SOURCES_FILE } = await import("../config.ts");
const { stores } = await import("../src/server/stores.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { GET, POST } = await import("../app/api/store-damage/route.ts");

const corruptCopies = (file: string) => fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + ".corrupt-") && !name.endsWith(".restored"));
const post = (body: unknown) => POST(new Request("http://localhost/api/store-damage", { method: "POST", body: JSON.stringify(body) }));

test("deleting a source keeps the damaged copy of the shared file, and the backups are clean", () => {
	stores.graphStore.upsertSource({ id: "src_gone", filePath: "gone.md", importedAt: "2026-01-01T00:00:00Z" });
	stores.graphStore.upsertSource({ id: "src_other", filePath: "other.md", importedAt: "2026-01-01T00:00:00Z" });
	fs.writeFileSync(SOURCES_FILE, "{ torn but holds src_other and src_gone");
	assert.equal(stores.graphStore.readSources().length, 1, "restored the last good backup before the torn write");
	const damaged = corruptCopies(SOURCES_FILE);
	assert.equal(damaged.length, 1);
	assert.equal(stores.graphStore.deleteSources(new Set(["src_gone"])), 1);
	assert.deepEqual(corruptCopies(SOURCES_FILE), damaged, "the damaged aggregate may hold the only copy of unrelated data");
	assert.equal(fs.readFileSync(path.join(path.dirname(SOURCES_FILE), damaged[0]!), "utf8"), "{ torn but holds src_other and src_gone");
	const backups = path.join(path.dirname(SOURCES_FILE), ".backups", "sources.json");
	for (const name of fs.readdirSync(backups)) assert.equal(fs.readFileSync(path.join(backups, name), "utf8").includes("src_gone"), false);
});

test("a settings.json damaged before its first backup can be reset to defaults, keeping the damaged copy", async () => {
	fs.rmSync(SETTINGS_FILE, { force: true });
	fs.rmSync(path.join(path.dirname(SETTINGS_FILE), ".backups", "settings.json"), { recursive: true, force: true });
	fs.writeFileSync(SETTINGS_FILE, "{ torn");
	assert.equal(readSettings()?.agent?.fileAccess?.restricted, true, "damaged settings fail closed for file access");
	assert.throws(() => writeSettings({ version: 1 }), /no usable backup/);
	const listing = await GET().json();
	assert.ok(listing.files.includes("settings.json"));
	assert.deepEqual(listing.resettable, ["settings.json"]);

	const reset = await post({ action: "reset", file: "settings.json" });
	assert.equal(reset.status, 200);
	assert.deepEqual((await reset.json()).resettable, []);
	assert.equal(corruptCopies(SETTINGS_FILE).length, 1, "the damaged copy is kept");
	assert.equal(fs.readFileSync(path.join(path.dirname(SETTINGS_FILE), corruptCopies(SETTINGS_FILE)[0]!), "utf8"), "{ torn");
	assert.equal(readSettings(), null, "reads as unset: defaults");
	assert.doesNotThrow(() => writeSettings({ version: 1 }));
	assert.ok((await GET().json()).files.includes("settings.json"), "the banner still names the kept copy");
});

test("reset refuses other files, an undamaged settings.json and malformed requests", async () => {
	assert.equal((await post({ action: "reset", file: "settings.json" })).status, 409, "nothing to reset");
	fs.writeFileSync(path.join(root, "chats-copy.json"), "{");
	assert.equal((await post({ action: "reset", file: "chats/c1.json" })).status, 409);
	assert.equal((await post({ action: "reset", file: "../auth.json" })).status, 409);
	assert.equal((await post({ action: "nope" })).status, 400);
	assert.equal((await POST(new Request("http://localhost/api/store-damage", { method: "POST", body: "not json" }))).status, 400);
	assert.equal(fs.readFileSync(process.env.LH_AUTH_FILE!, "utf8"), "{}\n");
});

test("a settings.json with a backup is restored, so it is never offered for reset", async () => {
	writeSettings({ version: 1, theme: "a" });
	writeSettings({ version: 1, theme: "b" });
	fs.writeFileSync(SETTINGS_FILE, "{ torn again");
	assert.equal((readSettings() as { theme?: string }).theme, "a");
	assert.deepEqual((await GET().json()).resettable, []);
});

test("reset restores a valid backup first when the process stopped after quarantine, and only then falls back to defaults", async () => {
	const dir = path.dirname(SETTINGS_FILE);
	const backups = path.join(dir, ".backups", "settings.json");
	writeSettings({ version: 1, theme: "kept" });
	writeSettings({ version: 1, theme: "newer" });
	// A stop after the damaged file was set aside but before the restore.
	fs.renameSync(SETTINGS_FILE, SETTINGS_FILE + ".corrupt-20990101000000000-00000000-0000-0000-0000-000000000001");
	assert.equal(fs.existsSync(SETTINGS_FILE), false);
	assert.deepEqual((await GET().json()).resettable, [], "a valid backup exists: reset is not offered");

	const response = await post({ action: "reset", file: "settings.json" });
	assert.equal(response.status, 200);
	assert.equal((await response.json()).outcome, "restored");
	assert.equal((readSettings() as { theme?: string }).theme, "kept", "the backup was restored, not defaults");

	// Only unparseable backups left: reset is offered and falls back to defaults.
	fs.rmSync(SETTINGS_FILE);
	fs.rmSync(backups, { recursive: true, force: true });
	fs.mkdirSync(backups, { recursive: true });
	fs.writeFileSync(path.join(backups, "latest"), "{ not valid");
	fs.writeFileSync(SETTINGS_FILE + ".corrupt-20990101000000000-00000000-0000-0000-0000-000000000002", "{ torn");
	assert.deepEqual((await GET().json()).resettable, ["settings.json"]);
	const fallback = await post({ action: "reset", file: "settings.json" });
	assert.equal((await fallback.json()).outcome, "reset");
	assert.equal(readSettings(), null);
});

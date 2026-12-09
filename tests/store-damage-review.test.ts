import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-damage-review-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { GRAPH_FORMAT_FILE, POSITIONS_FILE, RENDER_SETTINGS_FILE, SETTINGS_FILE, SOURCES_FILE, LEDGER_FILES } = await import("../config.ts");
const { stores } = await import("../src/server/stores.ts");
const { readRenderSettings, writeRenderSettings } = await import("../src/store/render-settings.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { STUDY_GOALS_SCHEMA_VERSION } = await import("../src/core/study-goals/contracts.ts");
const { createStudyGoalsStore } = await import("../src/store/study-goals.ts");
const { backupStoredFile, damagedStoreNames, readStoredJson, purgeStoredCopies, StoredDataCorruptError } = await import("../src/store/stored-data.ts");
const { assertGraphFormat } = await import("../src/store/graph-format.ts");

const backupsOf = (file: string) => {
	try { return fs.readdirSync(path.join(path.dirname(file), ".backups", path.basename(file))).sort(); }
	catch { return []; }
};
const corruptCopies = (file: string) => fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + ".corrupt-"));
const dirOf = (name: string) => fs.mkdtempSync(path.join(root, name));

// ─── B1: derived and sidecar graph files never turn damage into a failed view ───

test("B1: damaged positions read as no layout and the next write replaces them", () => {
	stores.graphStore.writePositions({ a: { x: 1, y: 2 } });
	fs.writeFileSync(POSITIONS_FILE, "{ torn");
	fs.rmSync(path.join(path.dirname(POSITIONS_FILE), ".backups"), { recursive: true, force: true });
	assert.deepEqual(stores.graphStore.readPositions(), {});
	assert.equal(corruptCopies(POSITIONS_FILE).length, 1, "the damaged bytes are preserved");
	stores.graphStore.writePositions({ b: { x: 3, y: 4 } });
	assert.deepEqual(stores.graphStore.readPositions(), { b: { x: 3, y: 4 } });
});

test("B1: damaged render settings with a backup restore; without one they read as defaults", () => {
	writeRenderSettings({});
	const saved = writeRenderSettings({});
	fs.writeFileSync(RENDER_SETTINGS_FILE, "garbage");
	assert.deepEqual(readRenderSettings(), saved, "restored from the pre-write backup");
	fs.writeFileSync(RENDER_SETTINGS_FILE, "garbage again");
	fs.rmSync(path.join(path.dirname(RENDER_SETTINGS_FILE), ".backups", "render-settings.json"), { recursive: true, force: true });
	assert.equal(readRenderSettings(), null, "no backup: first-boot defaults, never a 500");
	assert.doesNotThrow(() => writeRenderSettings({}));
	assert.ok(readRenderSettings());
});

test("B1: a stamped graph always has a format.json backup, and damage without one reads as unstamped", () => {
	stores.graphStore.appendNode({ id: "n_1", name: "One", statement: "S.", aliases: [], createdAt: "2026-01-01", provenance: [] });
	assert.ok(backupsOf(GRAPH_FORMAT_FILE).includes("latest"), "the stamp is backed up when it is written");
	fs.writeFileSync(GRAPH_FORMAT_FILE, "{ torn");
	assert.doesNotThrow(() => assertGraphFormat(), "restored from the stamp backup");
	assert.equal(JSON.parse(fs.readFileSync(GRAPH_FORMAT_FILE, "utf8")).version, 1);
	fs.rmSync(path.join(path.dirname(GRAPH_FORMAT_FILE), ".backups", "format.json"), { recursive: true, force: true });
	fs.writeFileSync(GRAPH_FORMAT_FILE, "{ torn again");
	assert.doesNotThrow(() => assertGraphFormat(), "no backup: lazy v1, as with a missing stamp");
	assert.doesNotThrow(() => stores.graphStore.appendNode({ id: "n_2", name: "Two", statement: "S.", aliases: [], createdAt: "2026-01-01", provenance: [] }));
	assert.equal(stores.graphStore.readNodes().length, 2);
});

// ─── B2: settings, jobs, proposals and rehearsals are backed up ───

test("B2: settings are backed up before a write and restore after damage", () => {
	writeSettings({ version: 1, theme: "one" });
	writeSettings({ version: 1, theme: "two" });
	assert.ok(backupsOf(SETTINGS_FILE).length >= 2);
	fs.writeFileSync(SETTINGS_FILE, "{ torn");
	assert.equal((readSettings() as { theme?: string }).theme, "one", "restored the last good text before the second write");
	assert.deepEqual(damagedStoreNames(path.dirname(SETTINGS_FILE)), ["settings.json"]);
});

test("B2: jobs are backed up and a damaged job record is restored", () => {
	const job = jobStore.createJob({ kind: "image" as never, chatId: "chat_x", toolCallId: "tc1" });
	jobStore.updateJob(job.id, { activity: "working" });
	const file = path.join(root, "jobs", `${job.id}.json`);
	assert.ok(backupsOf(file).length >= 1);
	fs.writeFileSync(file, "{ torn");
	assert.equal(jobStore.getJob(job.id)?.id, job.id);
});

test("B2: Study Goals proposals and rehearsals are backed up before a write", () => {
	const dir = dirOf("sg-b2-");
	const store = createStudyGoalsStore(dir);
	const proposal = (n: number) => ({ key: "p1", sourceIds: [], createdAt: "2026-01-01", model: null, proposal: { n } }) as never;
	store.writeProposal(proposal(1));
	store.writeProposal(proposal(2));
	const file = path.join(dir, "proposals", "p1.json");
	assert.ok(backupsOf(file).includes("latest"));
	fs.writeFileSync(file, "{ torn");
	assert.deepEqual((store.readProposal("p1") as unknown as { proposal: { n: number } }).proposal, { n: 1 });
	const rehearsal = (n: number) => ({ goalId: "g1", n }) as never;
	store.writeRehearsal(rehearsal(1));
	store.writeRehearsal(rehearsal(2));
	const rehearsals = fs.readdirSync(dir).find(name => name.includes("rehears"));
	assert.ok(rehearsals);
	assert.ok(backupsOf(path.join(dir, rehearsals!, "g1.json")).includes("latest"));
});

// ─── B3: a delete is real ───

test("B3: deleting a chat removes its backups and corrupt copies", () => {
	const chat = stores.chatStore.createChat("Private");
	stores.chatStore.renameChat(chat.id, "Private two");
	const file = path.join(root, "chats", `${chat.id}.json`);
	assert.ok(backupsOf(file).length > 0);
	fs.writeFileSync(`${file}.corrupt-20260101000000000-00000000-0000-0000-0000-000000000000`, "{ private");
	assert.equal(stores.chatStore.deleteChat(chat.id), true);
	assert.deepEqual(backupsOf(file), []);
	assert.deepEqual(corruptCopies(file), []);
	assert.equal(fs.existsSync(path.join(root, "chats", ".backups", `${chat.id}.json`)), false);
});

test("B3: deleting a job's chat removes the job backups", () => {
	const job = jobStore.createJob({ kind: "image" as never, chatId: "chat_gone", toolCallId: "tc2" });
	jobStore.updateJob(job.id, { activity: "done" });
	const file = path.join(root, "jobs", `${job.id}.json`);
	assert.ok(backupsOf(file).length > 0);
	jobStore.deleteJobsForChat("chat_gone");
	assert.deepEqual(backupsOf(file), []);
});

test("B3: deleting sources and purging ledgers leaves no old copy with the deleted content", () => {
	stores.graphStore.upsertSource({ id: "src_secret", filePath: "secret.md", importedAt: "2026-01-01T00:00:00Z" });
	stores.graphStore.upsertSource({ id: "src_keep", filePath: "keep.md", importedAt: "2026-01-01T00:00:00Z" });
	stores.graphStore.deleteSources(new Set(["src_secret"]));
	const everything = (dir: string) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter(entry => entry.isFile()).map(entry => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8")).join("\n");
	const graphDir = path.dirname(SOURCES_FILE);
	assert.equal(everything(graphDir).includes("src_secret"), false, "no backup keeps the deleted source");
	assert.ok(backupsOf(SOURCES_FILE).length > 0, "a clean backup is seeded after the purge");
	stores.graphStore.appendNode({ id: "n_purge", name: "Purge me", statement: "Private statement.", aliases: [], createdAt: "2026-01-01", provenance: [] });
	stores.graphStore.rewriteLedgers({ nodes: [] });
	assert.equal(everything(graphDir).includes("Private statement"), false);
	assert.ok(fs.existsSync(LEDGER_FILES.nodes));
});

test("B3: purgeStoredCopies removes only that file's copies", () => {
	const dir = dirOf("purge-");
	const a = path.join(dir, "a.json");
	const b = path.join(dir, "b.json");
	for (const file of [a, b]) { backupStoredFile(file, "{}"); fs.writeFileSync(`${file}.corrupt-20260101000000000-00000000-0000-0000-0000-000000000000`, "x"); }
	purgeStoredCopies(a);
	assert.deepEqual(backupsOf(a), []);
	assert.deepEqual(corruptCopies(a), []);
	assert.ok(backupsOf(b).length > 0);
	assert.equal(corruptCopies(b).length, 1);
});

// ─── B4: Study Goals backs up before a write, never on read ───

test("B4: reads do not write backups", () => {
	const dir = dirOf("sg-read-");
	const store = createStudyGoalsStore(dir);
	store.update(() => {});
	store.update(() => {});
	const before = fs.readdirSync(path.join(dir, ".backups", "goals.json")).map(name => [name, fs.statSync(path.join(dir, ".backups", "goals.json", name)).mtimeMs]);
	fs.writeFileSync(path.join(dir, "goals.json"), JSON.stringify({ version: STUDY_GOALS_SCHEMA_VERSION, settings: {}, sources: [], goals: [], activities: [], snoozes: [], historical: [] }));
	store.read();
	assert.deepEqual(fs.readdirSync(path.join(dir, ".backups", "goals.json")).map(name => [name, fs.statSync(path.join(dir, ".backups", "goals.json", name)).mtimeMs]), before);
});

test("B4: a bad but valid write cannot replace the day's first good copy, and unparseable text is never stored", () => {
	const dir = dirOf("sg-bad-");
	const store = createStudyGoalsStore(dir);
	const goal = (id: string) => ({ id, title: id, sourceIds: [] }) as never;
	store.update(record => { record.goals.push(goal("g_good")); });
	store.update(record => { record.goals.push(goal("g_two")); }); // first-of-day copy: the one-goal record
	store.update(record => { record.goals.length = 0; }); // bad but valid
	store.update(record => { record.goals.push(goal("g_after")); }); // latest now holds the bad (empty) text
	const dailies = fs.readdirSync(path.join(dir, ".backups", "goals.json")).filter(name => /^\d{4}-/.test(name));
	assert.equal(dailies.length, 1);
	const daily = JSON.parse(fs.readFileSync(path.join(dir, ".backups", "goals.json", dailies[0]!), "utf8"));
	assert.deepEqual(daily.goals.map((g: { id: string }) => g.id), ["g_good"], "the daily is the first text of the day, never replaced");
	// unparseable text never replaces a good copy
	const file = path.join(dir, "goals.json");
	const latestFile = path.join(dir, ".backups", "goals.json", "latest");
	const good = fs.readFileSync(latestFile, "utf8");
	backupStoredFile(file, "{ torn");
	assert.equal(fs.readFileSync(latestFile, "utf8"), good);
	// and a corrupt goals.json restores from the last good pre-write text
	fs.writeFileSync(file, "{ torn");
	assert.equal(store.read().goals.length, 0, "latest was the empty pre-write text; the daily copy is the fallback");
});

test("B4: the previous day's daily copy is kept", () => {
	const dir = dirOf("sg-prev-");
	const file = path.join(dir, "goals.json");
	const backups = path.join(dir, ".backups", "goals.json");
	fs.mkdirSync(backups, { recursive: true });
	fs.writeFileSync(path.join(backups, "2020-01-01"), "{\"day\":1}");
	backupStoredFile(file, "{\"day\":2}");
	assert.equal(fs.readFileSync(path.join(backups, "2020-01-01"), "utf8"), "{\"day\":1}");
	assert.equal(readStoredJson(path.join(dir, "missing.json")), undefined);
	assert.throws(() => { fs.writeFileSync(path.join(dir, "x.json"), "{"); readStoredJson(path.join(dir, "x.json")); }, StoredDataCorruptError);
});

// ─── nit: ENOTSUP from a directory fsync does not fail a landed rename ───

test("nit: a filesystem that cannot fsync a directory does not fail the write", { skip: process.platform === "win32" }, async t => {
	const { writeFileAtomicSync } = await import("../src/store/atomic-write.ts");
	const original = fs.fsyncSync;
	t.mock.method(fs, "fsyncSync", (fd: number) => {
		if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error("not supported"), { code: "EINVAL" });
		original(fd);
	});
	const file = path.join(dirOf("fsync-"), "a.json");
	writeFileAtomicSync(file, "{}");
	assert.equal(fs.readFileSync(file, "utf8"), "{}");
});

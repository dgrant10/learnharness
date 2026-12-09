import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createInterface } from "node:readline";
import { backupStoredFile, damagedStoreNames, readStoredJson, StoredDataCorruptError } from "../src/store/stored-data.ts";
import { writeFileAtomicSync } from "../src/store/atomic-write.ts";

function profile(t: TestContext) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-damage-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function quarantine(dir: string) {
	const damaged = fs.readdirSync(dir).filter(name => name.includes(".corrupt-") && !name.endsWith(".restored"));
	assert.equal(damaged.length, 1);
	return path.join(dir, damaged[0]!);
}

test("truncated JSON is quarantined and restored from the newest complete backup", t => {
	const dir = profile(t);
	const file = path.join(dir, "goals.json");
	const backups = path.join(dir, ".backups", "goals.json");
	fs.mkdirSync(backups, { recursive: true });
	fs.writeFileSync(path.join(backups, "2026-01-01"), "{\"goal\":1}");
	fs.writeFileSync(path.join(backups, "2026-01-02"), "{\"goal\":2}");
	fs.writeFileSync(path.join(backups, "2026-01-03"), "garbage");
	fs.writeFileSync(file, "{\"goal\":");
	assert.deepEqual(readStoredJson(file), { goal: 2 });
	assert.deepEqual(damagedStoreNames(dir), ["goals.json"]);
	assert.equal(fs.readFileSync(quarantine(dir), "utf8"), "{\"goal\":");
	assert.equal(fs.readFileSync(file, "utf8"), "{\"goal\":2}");
	fs.unlinkSync(file);
	assert.equal(readStoredJson(file), undefined, "a later intentional deletion cannot resurrect the backup");
});

test("garbage without a backup remains unavailable on every read", t => {
	const dir = profile(t);
	const file = path.join(dir, "evidence.json");
	fs.writeFileSync(file, "garbage");
	assert.throws(() => readStoredJson(file), StoredDataCorruptError);
	assert.throws(() => readStoredJson(file), StoredDataCorruptError);
	assert.equal(fs.readFileSync(quarantine(dir), "utf8"), "garbage");
	assert.equal(fs.existsSync(file), false);
});

test("quarantine rename failure leaves the original bytes in place", t => {
	const dir = profile(t);
	const file = path.join(dir, "chats.json");
	fs.writeFileSync(file, "{");
	const failure = Object.assign(new Error("synthetic rename failure"), { code: "EIO" });
	t.mock.method(fs, "renameSync", () => { throw failure; });
	assert.throws(() => readStoredJson(file), failure);
	assert.equal(fs.readFileSync(file, "utf8"), "{");
	assert.deepEqual(damagedStoreNames(dir), []);
});

test("ENOSPC during recovery preserves the quarantine and retries the same backup", t => {
	const dir = profile(t);
	const file = path.join(dir, "settings.json");
	backupStoredFile(file, "{\"version\":1}");
	fs.writeFileSync(file, "{");
	const failure = Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" });
	const original = fs.writeFileSync;
	const blocked = t.mock.method(fs, "writeFileSync", () => { throw failure; });
	assert.throws(() => readStoredJson(file), failure);
	assert.equal(fs.readFileSync(quarantine(dir), "utf8"), "{");
	assert.equal(fs.existsSync(file), false);
	assert.equal(fs.readdirSync(dir).some(name => name.includes(".tmp-")), false);
	blocked.mock.restore();
	assert.equal(fs.writeFileSync, original);
	assert.deepEqual(readStoredJson(file), { version: 1 });
});

test("backs up five daily copies and retains the pre-upgrade copy", t => {
	const dir = profile(t);
	const file = path.join(dir, "chat.json");
	const backups = path.join(dir, ".backups", "chat.json");
	fs.mkdirSync(backups, { recursive: true });
	for (let day = 1; day <= 7; day++) fs.writeFileSync(path.join(backups, `2000-01-0${day}`), "{}");
	backupStoredFile(file, "{}", 1);
	const names = fs.readdirSync(backups).sort();
	assert.equal(names.length, 7, "four old days, today, latest and the pre-upgrade copy");
	assert.deepEqual(names.filter(name => name.startsWith("2000")), ["2000-01-04", "2000-01-05", "2000-01-06", "2000-01-07"]);
	assert.equal(names.filter(name => name.endsWith("-v1")).length, 1);
});

test("atomic rename syncs the parent directory after the replacement", { skip: process.platform === "win32" }, t => {
	const dir = profile(t);
	const file = path.join(dir, "chat.json");
	const original = fs.fsyncSync;
	const synced: string[] = [];
	t.mock.method(fs, "fsyncSync", (fd: number) => {
		synced.push(fs.fstatSync(fd).isDirectory() ? "directory" : "file");
		if (synced.at(-1) === "directory") assert.equal(fs.readFileSync(file, "utf8"), "{}");
		original(fd);
	});
	writeFileAtomicSync(file, "{}");
	assert.deepEqual(synced, ["file", "directory"]);
});

test("competing processes refuse startup and a dead owner releases the lock", { timeout: 10000 }, async t => {
	const dir = profile(t);
	const moduleUrl = new URL("../src/store/data-directory-lock.ts", import.meta.url).href;
	function contender(hold: boolean) {
		return spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
			`import { lockDataDirectory } from ${JSON.stringify(moduleUrl)};
			try {
				lockDataDirectory(process.env.LH_DATA_DIR);
				console.log("locked");
				if (${hold}) setInterval(() => {}, 1000);
			} catch (error) { console.error(error.message); process.exitCode = 1; }`,
		], { env: { ...process.env, LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(dir, "auth.json") }, stdio: ["ignore", "pipe", "pipe"] });
	}
	const owner = contender(true);
	const ownerExit = once(owner, "exit");
	t.after(async () => {
		if (owner.exitCode === null && owner.signalCode === null) owner.kill();
		await ownerExit;
	});
	const ready = createInterface({ input: owner.stdout });
	assert.deepEqual(await once(ready, "line"), ["locked"]);
	ready.close();
	const other = contender(false);
	let error = "";
	other.stderr.on("data", chunk => { error += chunk; });
	assert.deepEqual(await once(other, "close"), [1, null]);
	assert.match(error, /another server owns the data directory/);
	const startupUrl = new URL("../instrumentation.ts", import.meta.url).href;
	const startup = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
		`import { register } from ${JSON.stringify(startupUrl)};
		// Model the framework catching a rejected hook and keeping the server alive.
		await register().catch(() => {});
		setInterval(() => {}, 1000);`,
	], { env: { ...process.env, NEXT_RUNTIME: "nodejs", NEXT_PHASE: "", LH_DATA_DIR: dir, LH_AUTH_FILE: path.join(dir, "auth.json") }, timeout: 4000, stdio: ["ignore", "pipe", "pipe"] });
	let startupError = "";
	startup.stderr.on("data", chunk => { startupError += chunk; });
	assert.deepEqual(await once(startup, "close"), [1, null]);
	assert.match(startupError, /LearnHarness cannot start.*another server owns the data directory/);
	owner.kill("SIGKILL");
	await ownerExit;
	const next = contender(false);
	assert.deepEqual(await once(next, "close"), [0, null]);
});
